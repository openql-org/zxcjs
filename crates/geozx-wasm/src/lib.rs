// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Thin boundary between geozx and TypeScript. It contains no mathematics.
//!
//! - Integers are never rounded to `number`. IDs are `u64` (`bigint` in JS); phases and
//!   coefficients are decimal strings, because converting a `bigint` to a fixed-width integer
//!   silently truncates values out of range.
//! - Errors are thrown as `"code|detail"` strings, which TypeScript converts to typed errors.

mod analysis;
#[cfg(test)]
mod boundary_tests;
mod circuit;
mod flow;
mod metric;
mod optimize;

use std::collections::BTreeMap;
use std::fmt::Write;

use geozx::rewrite::{
    self, CostRelation, RewriteLimits, RewriteMatch, RewriteReport, RuleId, SemanticVerification,
    TransportTerm, Verification,
};
use geozx::{
    Cyclotomic8, EdgeId, EdgeKind, Error, EuclideanSpace, EvaluationLimits, GlobalFactor, Graph,
    LayoutPoint, NodeId, NodeKind, Point, RationalPhase, SiteId, evaluate, wire_cost,
};
use wasm_bindgen::prelude::*;

/// Boundary version, which TypeScript checks. Incompatible changes increase it.
#[wasm_bindgen(js_name = abiVersion)]
pub fn abi_version() -> u32 {
    11
}

type Outcome<T> = Result<T, String>;

/// The text `code|detail` of an error, or `code:option|detail` if a larger value of an option allows
/// the operation.
fn encode(error: Error) -> String {
    match error.limit() {
        Some(name) => exceeded(error.code(), &option_name(name)),
        None => format!("{}|{error}", error.code()),
    }
}

fn exceeded(code: &str, option: &str) -> String {
    format!("{code}:{option}|{option} is exceeded")
}

/// The name in TypeScript of an option of geozx, such as `maxWork` for `max_work`.
fn option_name(name: &str) -> String {
    let mut parts = name.split('_');
    let first = parts.next().unwrap_or_default().to_owned();
    parts.fold(first, |text, part| {
        let (initial, rest) = part.split_at(part.len().min(1));
        text + &initial.to_ascii_uppercase() + rest
    })
}

fn invalid(message: impl std::fmt::Display) -> String {
    format!("InvalidArgument|{message}")
}

/// The value, which only a defect of the boundary or of geozx can leave out.
fn expected<T>(value: Option<T>, what: &str) -> Outcome<T> {
    value.ok_or_else(|| format!("Internal|{what} is missing"))
}

fn parse_integer(text: &str) -> Outcome<i128> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(invalid(format_args!("not a decimal integer: {text}")));
    }
    text.parse()
        .map_err(|_| format!("ArithmeticOverflow|integer does not fit in i128: {text}"))
}

fn parse_node_kind(text: &str) -> Outcome<NodeKind> {
    Ok(match text {
        "boundary" => NodeKind::Boundary,
        "Z" => NodeKind::ZSpider,
        "X" => NodeKind::XSpider,
        "H" => NodeKind::Hadamard,
        "identity" => NodeKind::Identity,
        _ => return Err(invalid(format_args!("unknown vertex type: {text}"))),
    })
}

pub fn node_kind_name(kind: NodeKind) -> &'static str {
    match kind {
        NodeKind::Boundary => "boundary",
        NodeKind::ZSpider => "Z",
        NodeKind::XSpider => "X",
        NodeKind::Hadamard => "H",
        NodeKind::Identity => "identity",
    }
}

fn parse_edge_kind(text: &str) -> Outcome<EdgeKind> {
    Ok(match text {
        "plain" => EdgeKind::Plain,
        "hadamard" => EdgeKind::Hadamard,
        "transport" => EdgeKind::Transport,
        _ => return Err(invalid(format_args!("unknown edge type: {text}"))),
    })
}

pub fn edge_kind_name(kind: EdgeKind) -> &'static str {
    match kind {
        EdgeKind::Plain => "plain",
        EdgeKind::Hadamard => "hadamard",
        EdgeKind::Transport => "transport",
    }
}

fn parse_rule(text: &str) -> Outcome<RuleId> {
    let rule = RuleId::ALL.into_iter().find(|rule| rule.as_str() == text);
    rule.ok_or_else(|| invalid(format_args!("unknown rule: {text}")))
}

/// Omitted limits take the geozx defaults.
fn evaluation_limits(
    max_edges: Option<u32>,
    max_entries: Option<u32>,
    max_work: Option<u32>,
) -> EvaluationLimits {
    let mut limits = EvaluationLimits::default();
    let assign = |limit: &mut usize, value: Option<u32>| {
        if let Some(value) = value {
            *limit = value as usize;
        }
    };
    assign(&mut limits.max_edges, max_edges);
    assign(&mut limits.max_entries, max_entries);
    assign(&mut limits.max_work, max_work);
    limits
}

fn verification(exact: bool, limits: EvaluationLimits) -> Verification {
    if exact {
        Verification::Exact(limits)
    } else {
        Verification::NotRequested
    }
}

fn json_list(items: impl Iterator<Item = String>) -> String {
    format!("[{}]", items.collect::<Vec<_>>().join(","))
}

fn json_ids(ids: &[NodeId]) -> String {
    json_list(ids.iter().map(|id| format!("\"{}\"", id.index())))
}

/// Decimal strings `[a0, a1, a2, a3, b]` of the value `(a0 + a1ω + a2ω² + a3ω³) / 2^b`.
pub fn json_scalar(value: Cyclotomic8) -> String {
    let [a, b, c, d] = value.coefficients();
    format!(r#"["{a}","{b}","{c}","{d}","{}"]"#, value.exponent())
}

/// Decimal strings `[p, n, d]` of the value `√2^p · exp(iπ · n/d)`.
fn json_factor(value: GlobalFactor) -> String {
    let (n, d) = (value.phase.numerator(), value.phase.denominator());
    format!(r#"["{}","{n}","{d}"]"#, value.sqrt2_power)
}

fn json_edge_ids(ids: &[EdgeId]) -> String {
    json_list(ids.iter().map(|id| format!("\"{}\"", id.index())))
}

fn json_string(text: &str) -> String {
    let mut json = String::from('"');
    for c in text.chars() {
        match c {
            '"' | '\\' => json.extend(['\\', c]),
            c if c < ' ' => {
                let _ = write!(json, "\\u{:04x}", c as u32);
            }
            c => json.push(c),
        }
    }
    json.push('"');
    json
}

fn json_terms(terms: &[TransportTerm]) -> String {
    json_list(terms.iter().map(|term| {
        let [a, b] = term.sites;
        let edge = term.edge.index();
        format!(r#"["{edge}","{}","{}"]"#, a.index(), b.index())
    }))
}

fn semantics_name(semantics: SemanticVerification) -> &'static str {
    match semantics {
        SemanticVerification::Exact => "exact",
        SemanticVerification::NotRequested => "notRequested",
    }
}

/// The name of a variant of an enum that later releases of geozx can extend, such as `stepLimit`.
fn variant_name(value: impl std::fmt::Debug) -> String {
    let text = format!("{value:?}");
    let name = text.split(|c: char| !c.is_alphanumeric()).next();
    let (first, rest) = name.unwrap_or_default().split_at(1);
    first.to_lowercase() + rest
}

fn json_report(report: &RewriteReport) -> String {
    let relation = match &report.cost.relation {
        CostRelation::UnchangedTerms => r#"{"type":"unchanged"}"#.into(),
        CostRelation::TriangleInequality { via } => {
            format!(r#"{{"type":"triangleInequality","via":"{}"}}"#, via.index())
        }
        CostRelation::IntervalBound {
            before_lower_bits,
            after_upper_bits,
        } => {
            // geozx checks that both are finite, so they are valid JSON.
            let [before, after] = [before_lower_bits, after_upper_bits].map(|&b| f64::from_bits(b));
            format!(r#"{{"type":"intervalBound","beforeLower":{before},"afterUpper":{after}}}"#)
        }
        other => format!(r#"{{"type":"{}"}}"#, variant_name(other)),
    };
    let tolerance = report.numerical_tolerance.as_deref();
    format!(
        concat!(
            r#"{{"rule":"{}","involvedVertices":{},"involvedEdges":{},"removedVertices":{},"#,
            r#""removedEdges":{},"addedEdges":{},"#,
            r#""scalarBefore":{},"scalarAfter":{},"factorBefore":{},"factorAfter":{},"relation":{},"removedTerms":{},"addedTerms":{},"#,
            r#""semantics":"{}","numericalTolerance":{}}}"#
        ),
        report.rule.as_str(),
        json_ids(&report.involved_nodes),
        json_edge_ids(&report.involved_edges),
        json_ids(&report.removed_nodes),
        json_edge_ids(&report.removed_edges),
        json_edge_ids(&report.added_edges),
        json_scalar(report.scalar_before),
        json_scalar(report.scalar_after),
        json_factor(report.factor_before),
        json_factor(report.factor_after),
        relation,
        json_terms(&report.cost.removed),
        json_terms(&report.cost.added),
        semantics_name(report.semantics),
        tolerance.map_or("null".into(), json_string),
    )
}

/// A candidate found by `WasmGraph::find_matches`. geozx rechecks it when it is applied.
#[wasm_bindgen]
pub struct WasmMatch(RewriteMatch);

#[wasm_bindgen]
impl WasmMatch {
    pub fn vertices(&self) -> Vec<u64> {
        self.0.nodes().map(NodeId::index).collect()
    }

    pub fn edges(&self) -> Vec<u64> {
        self.0.edges().map(EdgeId::index).collect()
    }
}

/// Handle that owns a geozx diagram.
///
/// geozx IDs cannot be made from integers, so the maps hold the issued ones. Removed IDs are
/// not reused, so a stale ID never refers to another element.
#[wasm_bindgen]
pub struct WasmGraph {
    graph: Graph,
    sites: BTreeMap<u64, SiteId>,
    nodes: BTreeMap<u64, NodeId>,
    edges: BTreeMap<u64, EdgeId>,
}

impl From<Graph> for WasmGraph {
    fn from(graph: Graph) -> Self {
        let sites = graph.space().sites().map(|(id, _)| (id.index(), id));
        let nodes = graph.nodes().map(|(id, _)| (id.index(), id));
        let edges = graph.edges().map(|(id, _)| (id.index(), id));
        WasmGraph {
            sites: sites.collect(),
            nodes: nodes.collect(),
            edges: edges.collect(),
            graph,
        }
    }
}

impl WasmGraph {
    /// Updates the ID maps after a rewrite. Rewrites do not add vertices or sites.
    fn track(&mut self, report: &RewriteReport) {
        for id in &report.removed_nodes {
            self.nodes.remove(&id.index());
        }
        for id in &report.removed_edges {
            self.edges.remove(&id.index());
        }
        for &id in &report.added_edges {
            self.edges.insert(id.index(), id);
        }
    }

    fn all_or_nothing<T>(
        &mut self,
        change: impl FnOnce(&mut WasmGraph) -> Outcome<T>,
    ) -> Outcome<T> {
        let mut changed = self.duplicate();
        let result = change(&mut changed)?;
        *self = changed;
        Ok(result)
    }

    fn node_id(&self, raw: u64) -> Outcome<NodeId> {
        let id = self.nodes.get(&raw).copied();
        id.ok_or_else(|| encode(Error::UnknownNode))
    }

    fn node_ids(&self, raw: &[u64]) -> Outcome<Vec<NodeId>> {
        raw.iter().map(|&id| self.node_id(id)).collect()
    }
}

#[wasm_bindgen]
impl WasmGraph {
    #[wasm_bindgen(constructor)]
    pub fn new(dimension: u32) -> WasmGraph {
        Graph::new(EuclideanSpace::new(dimension as usize)).into()
    }

    /// An independent copy with the same IDs.
    pub fn duplicate(&self) -> WasmGraph {
        self.graph.clone().into()
    }

    pub fn dimension(&self) -> u32 {
        // Dimensions enter as u32, so the conversion is lossless.
        self.graph.space().dimension() as u32
    }

    #[wasm_bindgen(js_name = standardSite)]
    pub fn standard_site(&self) -> Option<u64> {
        self.graph.space().standard_site().map(SiteId::index)
    }

    #[wasm_bindgen(js_name = addSite)]
    pub fn add_site(&mut self, coordinates: Vec<f64>) -> Outcome<u64> {
        let point = Point::new(coordinates).map_err(encode)?;
        let id = self.graph.space_mut().add_site(point).map_err(encode)?;
        self.sites.insert(id.index(), id);
        Ok(id.index())
    }

    /// `numerator` and `denominator` are either both given or both omitted.
    #[wasm_bindgen(js_name = addVertex)]
    pub fn add_vertex(
        &mut self,
        kind: &str,
        site: u64,
        numerator: Option<String>,
        denominator: Option<String>,
    ) -> Outcome<u64> {
        let kind = parse_node_kind(kind)?;
        let phase = match (numerator, denominator) {
            (None, None) => None,
            (Some(n), Some(d)) => {
                Some(RationalPhase::new(parse_integer(&n)?, parse_integer(&d)?).map_err(encode)?)
            }
            _ => return Err(invalid("incomplete phase")),
        };
        let site = self.sites.get(&site).copied();
        let site = site.ok_or_else(|| encode(Error::UnknownSite))?;
        let id = self.graph.add_node(kind, site, phase).map_err(encode)?;
        self.nodes.insert(id.index(), id);
        Ok(id.index())
    }

    #[wasm_bindgen(js_name = addEdge)]
    pub fn add_edge(&mut self, source: u64, target: u64, kind: &str) -> Outcome<u64> {
        let (a, b) = (self.node_id(source)?, self.node_id(target)?);
        let kind = parse_edge_kind(kind)?;
        let id = self.graph.add_edge(a, b, kind).map_err(encode)?;
        self.edges.insert(id.index(), id);
        Ok(id.index())
    }

    /// Adds all vertices or none. `phases` holds a numerator and a denominator per vertex, both
    /// empty for a vertex without a phase.
    #[wasm_bindgen(js_name = addVertices)]
    pub fn add_vertices(
        &mut self,
        kinds: Vec<String>,
        sites: Vec<u64>,
        phases: Vec<String>,
    ) -> Outcome<Vec<u64>> {
        if sites.len() != kinds.len() || phases.len() != 2 * kinds.len() {
            return Err(invalid("lists of different lengths"));
        }
        self.all_or_nothing(|g| {
            let items = kinds.iter().zip(sites).zip(phases.as_chunks::<2>().0);
            let add = |((kind, site), phase): ((&String, u64), &[String; 2])| {
                let part = |text: &String| (!text.is_empty()).then(|| text.clone());
                g.add_vertex(kind, site, part(&phase[0]), part(&phase[1]))
            };
            items.map(add).collect()
        })
    }

    /// Adds all edges or none.
    #[wasm_bindgen(js_name = addEdges)]
    pub fn add_edges(
        &mut self,
        sources: Vec<u64>,
        targets: Vec<u64>,
        kinds: Vec<String>,
    ) -> Outcome<Vec<u64>> {
        if targets.len() != sources.len() || kinds.len() != sources.len() {
            return Err(invalid("lists of different lengths"));
        }
        self.all_or_nothing(|g| {
            let items = sources.into_iter().zip(targets).zip(&kinds);
            items.map(|((a, b), kind)| g.add_edge(a, b, kind)).collect()
        })
    }

    #[wasm_bindgen(js_name = removeVertex)]
    pub fn remove_vertex(&mut self, vertex: u64) -> Outcome<()> {
        let id = self.node_id(vertex)?;
        let ports = self.graph.ports(id).map_err(encode)?;
        self.graph.remove_node(id).map_err(encode)?;
        self.nodes.remove(&vertex);
        for port in ports {
            self.edges.remove(&port.edge.index());
        }
        Ok(())
    }

    #[wasm_bindgen(js_name = removeEdge)]
    pub fn remove_edge(&mut self, edge: u64) -> Outcome<()> {
        let id = self.edges.get(&edge).copied();
        let id = id.ok_or_else(|| encode(Error::UnknownEdge))?;
        self.graph.remove_edge(id).map_err(encode)?;
        self.edges.remove(&edge);
        Ok(())
    }

    #[wasm_bindgen(js_name = setBoundaries)]
    pub fn set_boundaries(&mut self, inputs: Vec<u64>, outputs: Vec<u64>) -> Outcome<()> {
        let (inputs, outputs) = (self.node_ids(&inputs)?, self.node_ids(&outputs)?);
        self.graph.set_boundaries(inputs, outputs).map_err(encode)
    }

    #[wasm_bindgen(js_name = setLayout)]
    pub fn set_layout(&mut self, vertex: u64, x: f64, y: f64) -> Outcome<()> {
        let id = self.node_id(vertex)?;
        let point = LayoutPoint::new(x, y).map_err(encode)?;
        self.graph.set_layout(id, Some(point)).map_err(encode)
    }

    #[wasm_bindgen(js_name = clearLayout)]
    pub fn clear_layout(&mut self, vertex: u64) -> Outcome<()> {
        let id = self.node_id(vertex)?;
        self.graph.set_layout(id, None).map_err(encode)
    }

    /// Multiplies the linear map by `√2^power · exp(iπ · numerator/denominator)`.
    #[wasm_bindgen(js_name = multiplyFactor)]
    pub fn multiply_factor(
        &mut self,
        power: &str,
        numerator: &str,
        denominator: &str,
    ) -> Outcome<()> {
        let sqrt2_power = parse_integer(power)?;
        let phase = RationalPhase::new(parse_integer(numerator)?, parse_integer(denominator)?);
        let phase = phase.map_err(encode)?;
        let factor = GlobalFactor { sqrt2_power, phase };
        self.graph.multiply_factor(factor).map_err(encode)
    }

    #[wasm_bindgen(js_name = inputCount)]
    pub fn input_count(&self) -> usize {
        self.graph.inputs().len()
    }

    #[wasm_bindgen(js_name = outputCount)]
    pub fn output_count(&self) -> usize {
        self.graph.outputs().len()
    }

    pub fn validate(&self) -> Outcome<()> {
        self.graph.validate().map_err(encode)
    }

    /// The result is row-major: rows are outputs.
    pub fn evaluate(
        &self,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<String> {
        let limits = evaluation_limits(max_edges, max_entries, max_work);
        let matrix = evaluate(&self.graph, limits).map_err(encode)?;
        Ok(format!(
            r#"{{"inputs":{},"outputs":{},"data":{}}}"#,
            matrix.inputs(),
            matrix.outputs(),
            json_list(matrix.data().iter().copied().map(json_scalar))
        ))
    }

    #[wasm_bindgen(js_name = findMatches)]
    pub fn find_matches(&self, rule: &str) -> Outcome<Vec<WasmMatch>> {
        let found = rewrite::find_matches(&self.graph, parse_rule(rule)?).map_err(encode)?;
        Ok(found.into_iter().map(WasmMatch).collect())
    }

    #[wasm_bindgen(js_name = applyMatch)]
    pub fn apply_match(
        &mut self,
        candidate: &WasmMatch,
        exact: bool,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<String> {
        let check = verification(exact, evaluation_limits(max_edges, max_entries, max_work));
        let report = rewrite::apply(&mut self.graph, &candidate.0, check).map_err(encode)?;
        self.track(&report);
        Ok(json_report(&report))
    }

    /// `search_work` limits the search for matches, and `max_work` each exact comparison.
    #[allow(clippy::too_many_arguments)]
    pub fn simplify(
        &mut self,
        rules: Vec<String>,
        max_steps: u32,
        search_work: Option<u32>,
        exact: bool,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<String> {
        let rules = rules.iter().map(|rule| parse_rule(rule));
        let rules = rules.collect::<Outcome<Vec<_>>>()?;
        let check = verification(exact, evaluation_limits(max_edges, max_entries, max_work));
        let mut limits = RewriteLimits::from(max_steps as usize);
        if let Some(work) = search_work {
            limits.max_work = work as usize;
        }
        let report = rewrite::simplify(&mut self.graph, &rules, limits, check).map_err(encode)?;
        for step in &report.steps {
            self.track(step);
        }
        let stop = variant_name(report.stop);
        let steps = json_list(report.steps.iter().map(json_report));
        Ok(format!(r#"{{"stop":"{stop}","steps":{steps}}}"#))
    }

    /// `[value, transport count]`.
    #[wasm_bindgen(js_name = wireCost)]
    pub fn wire_cost(&self) -> Outcome<Vec<f64>> {
        let cost = wire_cost(&self.graph).map_err(encode)?;
        // A count of edges in 32-bit memory is far below 2^53.
        Ok(vec![cost.value, cost.transport_count as f64])
    }

    /// The diagram that applies `first` and then this one.
    pub fn compose(&self, first: &WasmGraph) -> Outcome<WasmGraph> {
        Ok(self.graph.compose(&first.graph).map_err(encode)?.into())
    }

    pub fn tensor(&self, other: &WasmGraph) -> Outcome<WasmGraph> {
        Ok(self.graph.tensor(&other.graph).map_err(encode)?.into())
    }

    /// Swaps inputs and outputs, and conjugates phases and the scalar.
    pub fn adjoint(&self) -> Outcome<WasmGraph> {
        Ok(self.graph.adjoint().map_err(encode)?.into())
    }

    #[wasm_bindgen(js_name = forgetGeometry)]
    pub fn forget_geometry(&self) -> Outcome<WasmGraph> {
        Ok(self.graph.forget_geometry().map_err(encode)?.into())
    }

    /// Places the diagram at a single site of a new space, whose dimension is the number of
    /// coordinates.
    #[wasm_bindgen(js_name = embedAt)]
    pub fn embed_at(&self, coordinates: Vec<f64>) -> Outcome<WasmGraph> {
        let mut space = EuclideanSpace::new(coordinates.len());
        let site = match space.standard_site() {
            Some(site) => site,
            None => {
                let point = Point::new(coordinates).map_err(encode)?;
                space.add_site(point).map_err(encode)?
            }
        };
        Ok(self.graph.embed_at(space, site).map_err(encode)?.into())
    }

    #[wasm_bindgen(js_name = isometricEmbed)]
    pub fn isometric_embed(&self, dimension: u32) -> Outcome<WasmGraph> {
        let embedded = self.graph.isometric_embed(dimension as usize);
        Ok(embedded.map_err(encode)?.into())
    }

    /// The whole diagram as JSON in one call.
    /// The format is internal to the boundary, not a storage format.
    pub fn snapshot(&self) -> String {
        let sites = self.graph.space().sites().map(|(id, point)| {
            // Display of a finite f64 round-trips and is valid JSON.
            let coordinates = json_list(point.coordinates().iter().map(f64::to_string));
            format!(r#"{{"id":"{}","coordinates":{coordinates}}}"#, id.index())
        });
        let vertices = self.graph.nodes().map(|(id, node)| {
            let mut json = format!(
                r#"{{"id":"{}","type":"{}","site":"{}""#,
                id.index(),
                node_kind_name(node.kind),
                node.site.index()
            );
            if let Some(phase) = node.phase {
                let (n, d) = (phase.numerator(), phase.denominator());
                let _ = write!(json, r#","phase":["{n}","{d}"]"#);
            }
            if let Some(layout) = node.layout {
                let [x, y] = layout.coordinates();
                let _ = write!(json, r#","layout":[{x},{y}]"#);
            }
            json + "}"
        });
        let edges = self.graph.edges().map(|(id, edge)| {
            let [a, b] = edge.endpoints;
            format!(
                r#"{{"id":"{}","source":"{}","target":"{}","type":"{}"}}"#,
                id.index(),
                a.index(),
                b.index(),
                edge_kind_name(edge.kind)
            )
        });
        format!(
            r#"{{"dimension":{},"scalar":{},"factor":{},"sites":{},"vertices":{},"edges":{},"inputs":{},"outputs":{}}}"#,
            self.graph.space().dimension(),
            json_scalar(self.graph.scalar()),
            json_factor(self.graph.factor()),
            json_list(sites),
            json_list(vertices),
            json_list(edges),
            json_ids(self.graph.inputs()),
            json_ids(self.graph.outputs()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use geozx::rewrite::StopReason;

    #[test]
    fn integers_are_never_truncated() {
        assert_eq!(parse_integer(&i128::MIN.to_string()), Ok(i128::MIN));
        let too_large = (i128::MAX as u128 + 1).to_string();
        assert!(parse_integer(&too_large).is_err_and(|e| e.starts_with("ArithmeticOverflow|")));
        for bad in ["", "-", "+1", "1.0", "1e3", " 1"] {
            assert!(parse_integer(bad).is_err_and(|e| e.starts_with("InvalidArgument|")));
        }
    }

    #[test]
    fn strings_are_valid_json() {
        assert_eq!(json_string("a\"b\\c\n"), r#""a\"b\\c\u000a""#);
    }

    #[test]
    fn variants_have_the_names_of_the_typescript_types() {
        assert_eq!(variant_name(StopReason::NoMatch), "noMatch");
        assert_eq!(variant_name(StopReason::StepLimit), "stepLimit");
        assert_eq!(variant_name(StopReason::WorkLimit), "workLimit");
        let bound = CostRelation::IntervalBound {
            before_lower_bits: 1,
            after_upper_bits: 0,
        };
        assert_eq!(variant_name(bound), "intervalBound");
    }

    #[test]
    fn id_maps_follow_rewrites() {
        let mut g = WasmGraph::new(0);
        let zero = || (Some("0".to_string()), Some("1".to_string()));
        let mut add = |kind| {
            let (n, d) = if kind == "Z" { zero() } else { (None, None) };
            g.add_vertex(kind, 0, n, d).unwrap()
        };
        let ids = ["boundary", "Z", "Z", "boundary"].map(&mut add);
        for pair in ids.windows(2) {
            g.add_edge(pair[0], pair[1], "plain").unwrap();
        }
        g.set_boundaries(vec![ids[0]], vec![ids[3]]).unwrap();
        let rules = RuleId::ALL.map(|rule| rule.as_str().to_string()).to_vec();
        g.simplify(rules, 10, None, true, None, None, None).unwrap();
        let rebuilt = WasmGraph::from(g.graph.clone());
        assert_eq!((&g.nodes, &g.edges), (&rebuilt.nodes, &rebuilt.edges));
        assert_eq!((g.nodes.len(), g.edges.len()), (2, 1));
    }

    #[test]
    fn stale_ids_never_refer_to_new_elements() {
        let mut g = WasmGraph::new(0);
        let a = g.add_vertex("H", 0, None, None).unwrap();
        let e = g.add_edge(a, a, "plain").unwrap();
        g.remove_vertex(a).unwrap();
        let b = g.add_vertex("H", 0, None, None).unwrap();
        assert_ne!(a, b);
        assert!(g.remove_edge(e).is_err());
        assert!(g.remove_vertex(a).is_err());
    }
}
