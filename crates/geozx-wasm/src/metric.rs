// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Passes diagrams to the cut ranks, the quantitative comparison and the hub realization of geozx.
//!
//! Options have the format of `optimize`.

use geozx::geometric::{LocatedCircuit, LocatedGraphLike, normalize_at};
use geozx::graphlike::GraphLikeLimits;
use geozx::quantitative::{
    CostComparison, DirectedDistance, DirectedRewriteReport, NumericalOrdering, NumericalPolicy,
    SemanticRelation, apply_nonincreasing, compare, compare_costs, semantic_equal,
    simplify_nonincreasing,
};
use geozx::spectrum::{CutState, IntegrationMethod, PlacedState, SpectrumLimits, SpectrumOptions};
use geozx::{BinaryMatrix, Error, EuclideanSpace, Point, RankLimits, WireCost};
use wasm_bindgen::prelude::*;

use crate::optimize::{Settings, json_extracted, json_reduction};
use crate::{
    Outcome, WasmGraph, WasmMatch, encode, evaluation_limits, invalid, json_list, json_report,
    parse_rule, semantics_name, variant_name,
};

fn take_rank_limits(settings: &mut Settings, limits: &mut RankLimits) {
    settings.take("maxEntries", &mut limits.max_entries);
    settings.take("maxWork", &mut limits.max_work);
}

fn rank_limits(options: &str) -> Outcome<RankLimits> {
    let mut settings = Settings::parse(options)?;
    let mut limits = RankLimits::default();
    take_rank_limits(&mut settings, &mut limits);
    settings.finish()?;
    Ok(limits)
}

fn take_spectrum_limits(settings: &mut Settings) -> SpectrumLimits {
    let mut limits = SpectrumLimits::default();
    take_rank_limits(settings, &mut limits.rank);
    settings.take("maxFactors", &mut limits.max_factors);
    settings.take("maxDimension", &mut limits.max_dimension);
    settings.take("maxDirections", &mut limits.max_directions);
    settings.take("maxCutEvaluations", &mut limits.max_cut_evaluations);
    limits
}

/// Handle that owns a state whose tensor factors have positions.
#[wasm_bindgen]
pub struct WasmPlacedState(PlacedState);

#[wasm_bindgen]
impl WasmPlacedState {
    /// `matrix` is row-major, with one column per factor. `coordinates` holds `dimension`
    /// numbers per factor.
    #[wasm_bindgen(constructor)]
    pub fn new(
        family: &str,
        rows: u32,
        columns: u32,
        matrix: Vec<u8>,
        dimension: u32,
        coordinates: Vec<f64>,
        options: &str,
    ) -> Outcome<WasmPlacedState> {
        let limits = rank_limits(options)?;
        let (columns, dimension) = (columns as usize, dimension as usize);
        let matrix = BinaryMatrix::new(rows as usize, columns, matrix, limits).map_err(encode)?;
        let state = match family {
            "graph" => CutState::graph_state(matrix, limits),
            "css" => CutState::css_state(matrix, limits),
            _ => return Err(invalid(format_args!("unknown family: {family}"))),
        };
        let state = state.map_err(encode)?;
        if columns.checked_mul(dimension) != Some(coordinates.len()) {
            return Err(invalid("each factor needs one position"));
        }
        let mut space = EuclideanSpace::new(dimension);
        let sites = match space.standard_site() {
            Some(site) => vec![site; columns],
            None => {
                let mut add = |point: &[f64]| space.add_site(Point::new(point.to_vec())?);
                let sites = coordinates.chunks_exact(dimension).map(&mut add);
                sites.collect::<Result<_, Error>>().map_err(encode)?
            }
        };
        let placed = PlacedState::new(state, space, sites).map_err(encode)?;
        Ok(WasmPlacedState(placed))
    }

    pub fn factors(&self) -> u32 {
        // The number of factors is a u32 or a number of vertices in 32-bit memory.
        self.0.sites().len() as u32
    }

    pub fn dimension(&self) -> u32 {
        self.0.space().dimension() as u32
    }

    /// `side` holds 0 or 1 for each factor.
    #[wasm_bindgen(js_name = log2CutRank)]
    pub fn log2_cut_rank(&self, side: Vec<u8>, options: &str) -> Outcome<u32> {
        let side: Vec<_> = side.iter().map(|&bit| bit != 0).collect();
        let limits = rank_limits(options)?;
        let rank = self.0.state().log2_cut_rank(&side, limits);
        // The rank is at most the number of factors.
        Ok(rank.map_err(encode)? as u32)
    }

    #[wasm_bindgen(js_name = projectionIntegral)]
    pub fn projection_integral(&self, direction: Vec<f64>, options: &str) -> Outcome<f64> {
        let mut settings = Settings::parse(options)?;
        let limits = take_spectrum_limits(&mut settings);
        settings.finish()?;
        self.0
            .projection_integral(&direction, limits)
            .map_err(encode)
    }

    pub fn estimate(&self, seed: Option<u64>, options: &str) -> Outcome<String> {
        let mut settings = Settings::parse(options)?;
        let mut choice = SpectrumOptions {
            limits: take_spectrum_limits(&mut settings),
            ..SpectrumOptions::default()
        };
        settings.take("planarDirections", &mut choice.planar_directions);
        settings.take("gaussianSamples", &mut choice.gaussian_samples);
        settings.finish()?;
        choice.seed = seed.unwrap_or(choice.seed);
        let estimate = self.0.estimate(choice).map_err(encode)?;
        // geozx returns finite numbers, so their display is valid JSON.
        let method = match estimate.method {
            IntegrationMethod::ZeroDimensional => r#""method":"zeroDimensional""#.into(),
            IntegrationMethod::Line => r#""method":"line""#.into(),
            IntegrationMethod::PlanarMidpoint {
                directions,
                refinement_difference,
            } => format!(
                r#""method":"planarMidpoint","directions":{directions},"refinementDifference":{refinement_difference}"#
            ),
            IntegrationMethod::GaussianMonteCarlo {
                seed,
                samples,
                sample_variance,
                standard_error,
            } => format!(
                r#""method":"gaussianMonteCarlo","seed":"{seed}","samples":{samples},"sampleVariance":{sample_variance},"standardError":{standard_error}"#
            ),
        };
        Ok(format!(r#"{{"value":{},{method}}}"#, estimate.value))
    }
}

fn json_cost(cost: WireCost) -> String {
    let (value, count) = (cost.value, cost.transport_count);
    format!(r#"{{"value":{value},"transportCount":{count}}}"#)
}

fn json_costs(costs: &CostComparison) -> String {
    let ordering = match costs.ordering {
        NumericalOrdering::EstimatedDecrease => "estimatedDecrease",
        NumericalOrdering::WithinTolerance => "withinTolerance",
        NumericalOrdering::EstimatedIncrease => "estimatedIncrease",
    };
    format!(
        r#"{{"before":{},"after":{},"delta":{},"tolerance":{},"ordering":"{ordering}"}}"#,
        json_cost(costs.before),
        json_cost(costs.after),
        costs.delta,
        costs.tolerance,
    )
}

fn json_semantics(relation: &SemanticRelation) -> String {
    match relation {
        SemanticRelation::Equal => r#"{"relation":"equal"}"#.into(),
        SemanticRelation::Different => r#"{"relation":"different"}"#.into(),
        SemanticRelation::Unknown(error) => {
            format!(r#"{{"relation":"unknown","reason":"{}"}}"#, error.code())
        }
    }
}

fn json_directed(step: &DirectedRewriteReport) -> String {
    let (rewrite, costs) = (json_report(&step.rewrite), json_costs(&step.costs));
    format!(r#"{{"rewrite":{rewrite},"costs":{costs}}}"#)
}

/// `[absolute, relative]`; omitted values take the geozx defaults.
fn policy(tolerance: &[f64]) -> Outcome<NumericalPolicy> {
    match *tolerance {
        [] => Ok(NumericalPolicy::default()),
        [absolute, relative] => NumericalPolicy::new(absolute, relative).map_err(encode),
        _ => Err(invalid("a tolerance has two parts")),
    }
}

#[wasm_bindgen]
impl WasmGraph {
    /// The state of a diagram without inputs, with each factor at the site of its output.
    #[wasm_bindgen(js_name = placedState)]
    pub fn placed_state(&self, options: &str) -> Outcome<WasmPlacedState> {
        let placed = PlacedState::from_graph(&self.graph, rank_limits(options)?);
        Ok(WasmPlacedState(placed.map_err(encode)?))
    }

    #[wasm_bindgen(js_name = semanticEqual)]
    pub fn semantic_equal(
        &self,
        after: &WasmGraph,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<String> {
        let limits = evaluation_limits(max_edges, max_entries, max_work);
        let relation = semantic_equal(&self.graph, &after.graph, limits).map_err(encode)?;
        Ok(json_semantics(&relation))
    }

    #[wasm_bindgen(js_name = compareCosts)]
    pub fn compare_costs(&self, after: &WasmGraph, tolerance: Vec<f64>) -> Outcome<String> {
        let costs = compare_costs(&self.graph, &after.graph, policy(&tolerance)?);
        Ok(json_costs(&costs.map_err(encode)?))
    }

    pub fn compare(
        &self,
        after: &WasmGraph,
        tolerance: Vec<f64>,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<String> {
        let limits = evaluation_limits(max_edges, max_entries, max_work);
        let result = compare(&self.graph, &after.graph, limits, policy(&tolerance)?);
        let result = result.map_err(encode)?;
        let distance = match &result.distance {
            DirectedDistance::FiniteEstimate(value) => value.to_string(),
            DirectedDistance::Infinite => r#""infinite""#.into(),
            DirectedDistance::Unknown(_) => "null".into(),
        };
        Ok(format!(
            r#"{{"semantics":{},"costs":{},"distance":{distance}}}"#,
            json_semantics(&result.semantics),
            json_costs(&result.costs),
        ))
    }

    #[wasm_bindgen(js_name = applyNonIncreasing)]
    pub fn apply_non_increasing(
        &mut self,
        candidate: &WasmMatch,
        tolerance: Vec<f64>,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<String> {
        let limits = evaluation_limits(max_edges, max_entries, max_work);
        let policy = policy(&tolerance)?;
        let step = apply_nonincreasing(&mut self.graph, &candidate.0, limits, policy);
        let step = step.map_err(encode)?;
        self.track(&step.rewrite);
        Ok(json_directed(&step))
    }

    #[wasm_bindgen(js_name = simplifyNonIncreasing)]
    pub fn simplify_non_increasing(
        &mut self,
        rules: Vec<String>,
        max_steps: u32,
        tolerance: Vec<f64>,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<String> {
        let rules = rules.iter().map(|rule| parse_rule(rule));
        let rules = rules.collect::<Outcome<Vec<_>>>()?;
        let limits = evaluation_limits(max_edges, max_entries, max_work);
        let policy = policy(&tolerance)?;
        let steps = max_steps as usize;
        let report = simplify_nonincreasing(&mut self.graph, &rules, steps, limits, policy)
            .map_err(encode)?;
        for step in &report.steps {
            self.track(&step.rewrite);
        }
        let stop = variant_name(report.stop);
        let steps = json_list(report.steps.iter().map(json_directed));
        Ok(format!(r#"{{"stop":"{stop}","steps":{steps}}}"#))
    }

    /// Computes the diagram at one of its sites, and keeps the sites of its boundaries.
    #[wasm_bindgen(js_name = normalizeAt)]
    pub fn normalize_at(&self, hub: u64, options: &str) -> Outcome<WasmLocated> {
        let mut settings = Settings::parse(options)?;
        let mut limits = GraphLikeLimits::default();
        settings.take("maxVertices", &mut limits.max_vertices);
        settings.take("maxEdges", &mut limits.max_edges);
        settings.take("maxSteps", &mut limits.max_steps);
        let check = settings.verification()?;
        settings.finish()?;
        let hub = self.sites.get(&hub).copied();
        let hub = hub.ok_or_else(|| encode(Error::UnknownSite))?;
        let located = normalize_at(&self.graph, hub, limits, check).map_err(encode)?;
        Ok(WasmLocated(located))
    }
}

/// Handle that owns a graph-like diagram computed at one site.
#[wasm_bindgen]
pub struct WasmLocated(LocatedGraphLike);

#[wasm_bindgen]
impl WasmLocated {
    pub fn semantics(&self) -> String {
        semantics_name(self.0.semantics).into()
    }

    /// The graph-like diagram in dimension 0.
    pub fn logical(&self) -> WasmGraph {
        self.0.logical().graph().clone().into()
    }

    #[wasm_bindgen(js_name = toGraph)]
    pub fn to_graph(&self) -> Outcome<WasmGraph> {
        Ok(self.0.to_graph().map_err(encode)?.into())
    }

    pub fn reduce(&mut self, max_steps: u32, options: &str) -> Outcome<String> {
        let mut settings = Settings::parse(options)?;
        let check = settings.verification()?;
        settings.finish()?;
        let report = self.0.reduce(max_steps as usize, check).map_err(encode)?;
        Ok(json_reduction(&report))
    }

    pub fn extract(&self, options: &str) -> Outcome<WasmLocatedCircuit> {
        let limits = Settings::parse(options)?.extraction()?;
        let circuit = self.0.extract(limits).map_err(encode)?;
        Ok(WasmLocatedCircuit(circuit))
    }
}

/// Handle that owns a circuit extracted from a `WasmLocated`.
#[wasm_bindgen]
pub struct WasmLocatedCircuit(LocatedCircuit);

#[wasm_bindgen]
impl WasmLocatedCircuit {
    pub fn describe(&self) -> String {
        json_extracted(self.0.logical())
    }

    #[wasm_bindgen(js_name = toGraph)]
    pub fn to_graph(&self) -> Outcome<WasmGraph> {
        Ok(self.0.to_graph().map_err(encode)?.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code<T>(result: Outcome<T>) -> String {
        let error = result.err().unwrap();
        error.split('|').next().unwrap().into()
    }

    #[test]
    fn malformed_states_are_rejected() {
        let state = |family: &str, matrix: &[u8], coordinates: &[f64], options: &str| {
            let (matrix, coordinates) = (matrix.to_vec(), coordinates.to_vec());
            WasmPlacedState::new(family, 2, 2, matrix, 1, coordinates, options)
        };
        let pair = [0, 1, 1, 0];
        let placed = state("graph", &pair, &[0., 3.], "maxWork=99").unwrap();
        assert_eq!((placed.factors(), placed.dimension()), (2, 1));
        assert_eq!(placed.log2_cut_rank(vec![1, 0], ""), Ok(1));
        assert_eq!(
            code(state("other", &pair, &[0., 3.], "")),
            "InvalidArgument"
        );
        assert_eq!(code(state("graph", &pair, &[0.], "")), "InvalidArgument");
        assert_eq!(
            code(state("graph", &pair, &[0., 3.], "maxGates=1")),
            "InvalidArgument"
        );
        assert_eq!(
            code(state("graph", &[0, 1], &[0., 3.], "")),
            "ShapeMismatch"
        );
        assert_eq!(
            code(state("graph", &pair, &[0., 3.], "maxEntries=3")),
            "RankLimit"
        );
        assert_eq!(code(placed.estimate(None, "maxFactors=1")), "SpectrumLimit");
        // The number of coordinates must not wrap around.
        let huge = WasmPlacedState::new("graph", 0, 0, vec![], u32::MAX, vec![], "");
        assert_eq!(huge.unwrap().factors(), 0);
    }

    #[test]
    fn tolerances_have_two_parts() {
        assert_eq!(policy(&[]), Ok(NumericalPolicy::default()));
        assert_eq!(code(policy(&[1.])), "InvalidArgument");
        assert_eq!(code(policy(&[1., f64::NAN])), "InvalidTolerance");
    }
}
