// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Passes graph-like diagrams to the flow search and the measurement patterns of geozx, and any
//! diagrams to its Pauli webs.
//!
//! Options have the format of `optimize`. A certificate arrives as lines `layer vertices`, with
//! the outputs first, and `correct vertex vertices`. These formats are internal to the boundary.

use std::collections::{BTreeMap, BTreeSet};

use geozx::diagram::DiagramLimits;
use geozx::gflow::{GFlowCertificate, GFlowLimits, GFlowSearch, find_gflow, validate_gflow};
use geozx::measurement_pattern::{
    MeasurementPattern, MeasurementStep, PatternCommand, PatternOptions,
    extract_measurement_pattern,
};
use geozx::pauli::Pauli;
use geozx::pauli_flow::{
    Measurement, PauliFlowCertificate, PauliFlowLimits, PauliFlowSearch, find_pauli_flow,
    validate_pauli_flow, xy_measurements,
};
use geozx::pauli_web::{BoundaryPauli, PauliWeb, PauliWebs};
use geozx::{Error, NodeId, Port, RationalPhase};
use wasm_bindgen::prelude::*;

use crate::circuit::list;
use crate::optimize::Settings;
use crate::{
    Outcome, WasmGraph, encode, exceeded, invalid, json_factor, json_ids, json_list, json_scalar,
    semantics_name,
};

type Layers = Vec<Vec<NodeId>>;
type Corrections = BTreeMap<NodeId, BTreeSet<NodeId>>;
type Labels = BTreeMap<NodeId, Measurement>;

const MEASUREMENTS: [(&str, Measurement); 6] = [
    ("XY", Measurement::Xy),
    ("XZ", Measurement::Xz),
    ("YZ", Measurement::Yz),
    ("X", Measurement::X),
    ("Y", Measurement::Y),
    ("Z", Measurement::Z),
];

fn json_flow(layers: &Layers, corrections: &Corrections) -> String {
    let set = |(id, set): (&NodeId, &BTreeSet<NodeId>)| {
        let set: Vec<_> = set.iter().copied().collect();
        format!(r#"["{}",{}]"#, id.index(), json_ids(&set))
    };
    format!(
        r#"{{"layers":{},"corrections":{}}}"#,
        json_list(layers.iter().map(|layer| json_ids(layer))),
        json_list(corrections.iter().map(set)),
    )
}

fn json_blocked(blocked: &[NodeId]) -> String {
    format!(r#"{{"blocked":{}}}"#, json_ids(blocked))
}

fn json_phase(phase: RationalPhase) -> String {
    format!(r#"["{}","{}"]"#, phase.numerator(), phase.denominator())
}

fn axis_name(axis: Pauli) -> &'static str {
    match axis {
        Pauli::I => "I",
        Pauli::X => "X",
        Pauli::Y => "Y",
        Pauli::Z => "Z",
    }
}

fn json_boundary_pauli(boundary: &BoundaryPauli) -> String {
    let axes = |list: &[Pauli]| {
        let quoted = |&axis: &Pauli| format!(r#""{}""#, axis_name(axis));
        json_list(list.iter().map(quoted))
    };
    format!(
        r#"{{"outputs":{},"inputs":{},"phase":{}}}"#,
        axes(&boundary.outputs),
        axes(&boundary.inputs),
        boundary.phase
    )
}

fn json_web(web: &PauliWeb) -> String {
    let edges = web.edges.iter().map(|(edge, &[a, b])| {
        let (a, b) = (axis_name(a), axis_name(b));
        format!(r#"["{}",["{a}","{b}"]]"#, edge.index())
    });
    format!(
        r#"{{"edges":{},"boundary":{}}}"#,
        json_list(edges),
        json_boundary_pauli(&web.boundary)
    )
}

fn json_measurement(step: &MeasurementStep) -> String {
    let corrections = step.corrections.iter().map(|c| {
        let axis = axis_name(c.axis);
        format!(r#"{{"qubit":{},"axis":"{axis}"}}"#, c.qubit)
    });
    format!(
        r#"{{"vertex":"{}","qubit":{},"angle":{},"corrections":{},"phaseCorrection":{}}}"#,
        step.vertex.index(),
        step.qubit,
        json_phase(step.angle),
        json_list(corrections),
        json_phase(step.phase_correction),
    )
}

fn json_command(command: &PatternCommand) -> String {
    match *command {
        PatternCommand::PreparePlus { qubit, site } => {
            let site = site.index();
            format!(r#"{{"type":"prepare","qubit":{qubit},"site":"{site}"}}"#)
        }
        PatternCommand::Cz { a, b } => format!(r#"{{"type":"cz","qubits":[{a},{b}]}}"#),
        PatternCommand::Measure { step } => {
            format!(r#"{{"type":"measure","measurement":{step}}}"#)
        }
        PatternCommand::ZPhase { qubit, phase } => {
            let phase = json_phase(phase);
            format!(r#"{{"type":"phase","qubit":{qubit},"phase":{phase}}}"#)
        }
        PatternCommand::Swap { a, b } => format!(r#"{{"type":"swap","qubits":[{a},{b}]}}"#),
    }
}

fn web_work(options: &str) -> Outcome<usize> {
    let mut settings = Settings::parse(options)?;
    let mut work = 100_000_000;
    settings.take("maxWork", &mut work);
    settings.finish()?;
    Ok(work)
}

#[wasm_bindgen]
impl WasmGraph {
    /// A basis of the Pauli webs of any diagram.
    #[wasm_bindgen(js_name = pauliWebs)]
    pub fn pauli_webs(&self, options: &str) -> Outcome<String> {
        let webs = PauliWebs::new(&self.graph, web_work(options)?).map_err(encode)?;
        Ok(format!(
            r#"{{"stabilizers":{},"regions":{}}}"#,
            json_list(webs.stabilizers().iter().map(json_web)),
            json_list(webs.detecting_regions().iter().map(json_web)),
        ))
    }

    /// Moves errors to the boundary. Error `k` has the axis `axes[k]` at the end `ends[k]` of the
    /// edge `edges[k]`; end 0 is the source.
    #[wasm_bindgen(js_name = propagatePaulis)]
    pub fn propagate_paulis(
        &self,
        edges: &[u64],
        ends: &[u8],
        axes: &str,
        options: &str,
    ) -> Outcome<String> {
        if edges.len() != ends.len() || edges.len() != axes.len() {
            return Err(invalid("every error needs an edge, an end and an axis"));
        }
        let errors = edges.iter().zip(ends).zip(axes.chars());
        let errors = errors.map(|((raw, &end), axis)| {
            let edge = self.edges.get(raw).copied();
            let edge = edge.ok_or_else(|| encode(Error::UnknownEdge))?;
            let axis = match axis {
                'I' => Pauli::I,
                'X' => Pauli::X,
                'Y' => Pauli::Y,
                'Z' => Pauli::Z,
                _ => return Err(invalid(format_args!("unknown axis: {axis}"))),
            };
            let end = usize::from(end);
            Ok((Port { edge, end }, axis))
        });
        let errors = errors.collect::<Outcome<Vec<_>>>()?;
        let webs = PauliWebs::new(&self.graph, web_work(options)?).map_err(encode)?;
        let syndrome = webs.syndrome(&errors).map_err(encode)?;
        let boundary = webs.propagate(&errors).map_err(encode)?;
        Ok(format!(
            r#"{{"syndrome":{},"boundary":{}}}"#,
            json_list(syndrome.iter().map(usize::to_string)),
            boundary.map_or("null".into(), |b| json_boundary_pauli(&b)),
        ))
    }
}

/// The limits that both kinds of flow have.
fn flow_limits(options: &str, vertices: &mut usize, work: &mut usize) -> Outcome<()> {
    let mut settings = Settings::parse(options)?;
    settings.take("maxVertices", vertices);
    settings.take("maxWork", work);
    settings.finish()
}

fn gflow_limits(options: &str) -> Outcome<GFlowLimits> {
    let mut limits = GFlowLimits::default();
    flow_limits(options, &mut limits.max_vertices, &mut limits.max_work)?;
    Ok(limits)
}

fn pauli_flow_limits(options: &str) -> Outcome<PauliFlowLimits> {
    let mut limits = PauliFlowLimits::default();
    flow_limits(options, &mut limits.max_vertices, &mut limits.max_work)?;
    Ok(limits)
}

impl WasmGraph {
    fn vertex_list(&self, text: &str) -> Outcome<Vec<NodeId>> {
        list(text, |id| {
            let id = id.parse();
            self.node_id(id.map_err(|_| invalid(format_args!("not a vertex: {text}")))?)
        })
    }

    fn vertex_set(&self, text: &str) -> Outcome<BTreeSet<NodeId>> {
        let vertices = self.vertex_list(text)?;
        let set: BTreeSet<_> = vertices.iter().copied().collect();
        if set.len() == vertices.len() {
            Ok(set)
        } else {
            Err(invalid("a vertex occurs twice in a correction set"))
        }
    }

    fn certificate(&self, text: &str) -> Outcome<(Layers, Corrections)> {
        let (mut layers, mut corrections) = (Vec::new(), BTreeMap::new());
        for line in text.lines() {
            let mut fields = line.split(' ');
            let mut field = || fields.next().unwrap_or("");
            match field() {
                "layer" => layers.push(self.vertex_list(field())?),
                "correct" => {
                    let vertex = self.vertex_list(field())?;
                    let set = self.vertex_set(field())?;
                    if vertex.len() != 1 || corrections.insert(vertex[0], set).is_some() {
                        return Err(invalid("a vertex has two correction sets"));
                    }
                }
                _ => return Err(invalid(format_args!("malformed certificate: {line}"))),
            }
        }
        Ok((layers, corrections))
    }

    fn labels(&self, vertices: &[u64], measurements: &[String]) -> Outcome<Labels> {
        if vertices.len() != measurements.len() {
            return Err(invalid("each vertex needs one measurement"));
        }
        let mut labels = BTreeMap::new();
        for (&vertex, name) in vertices.iter().zip(measurements) {
            let found = MEASUREMENTS.iter().find(|(known, _)| known == name);
            let (_, measurement) =
                found.ok_or_else(|| invalid(format_args!("unknown measurement: {name}")))?;
            labels.insert(self.node_id(vertex)?, *measurement);
        }
        Ok(labels)
    }
}

#[wasm_bindgen]
impl WasmGraph {
    /// A certificate, or the vertices for which none exists.
    #[wasm_bindgen(js_name = findGflow)]
    pub fn find_gflow(&self, options: &str) -> Outcome<String> {
        let limits = gflow_limits(options)?;
        let found = find_gflow(&self.graph_like()?, limits).map_err(encode)?;
        Ok(match found {
            GFlowSearch::Found(flow) => json_flow(&flow.layers, &flow.corrections),
            GFlowSearch::NoFlow { blocked } => json_blocked(&blocked),
        })
    }

    #[wasm_bindgen(js_name = validateGflow)]
    pub fn validate_gflow(&self, certificate: &str, options: &str) -> Outcome<()> {
        let limits = gflow_limits(options)?;
        let (layers, corrections) = self.certificate(certificate)?;
        let certificate = GFlowCertificate {
            layers,
            corrections,
        };
        validate_gflow(&self.graph_like()?, &certificate, limits).map_err(encode)
    }

    /// Pairs of a vertex and the measurement that its phase corresponds to.
    #[wasm_bindgen(js_name = xyMeasurements)]
    pub fn xy_measurements(&self, options: &str) -> Outcome<String> {
        let limits = pauli_flow_limits(options)?;
        let labels = xy_measurements(&self.graph_like()?, limits).map_err(encode)?;
        let pair = |(id, label): (&NodeId, &Measurement)| {
            let known = MEASUREMENTS.iter().find(|(_, known)| known == label);
            let name = known.map_or("", |(name, _)| name);
            format!(r#"["{}","{name}"]"#, id.index())
        };
        Ok(json_list(labels.iter().map(pair)))
    }

    #[wasm_bindgen(js_name = findPauliFlow)]
    pub fn find_pauli_flow(
        &self,
        vertices: Vec<u64>,
        measurements: Vec<String>,
        options: &str,
    ) -> Outcome<String> {
        let limits = pauli_flow_limits(options)?;
        let labels = self.labels(&vertices, &measurements)?;
        let found = find_pauli_flow(&self.graph_like()?, &labels, limits).map_err(encode)?;
        Ok(match found {
            PauliFlowSearch::Found(flow) => json_flow(&flow.layers, &flow.corrections),
            PauliFlowSearch::NoFlow { blocked } => json_blocked(&blocked),
        })
    }

    #[wasm_bindgen(js_name = validatePauliFlow)]
    pub fn validate_pauli_flow(
        &self,
        vertices: Vec<u64>,
        measurements: Vec<String>,
        certificate: &str,
        options: &str,
    ) -> Outcome<()> {
        let limits = pauli_flow_limits(options)?;
        let labels = self.labels(&vertices, &measurements)?;
        let (layers, corrections) = self.certificate(certificate)?;
        let certificate = PauliFlowCertificate {
            layers,
            corrections,
        };
        validate_pauli_flow(&self.graph_like()?, &labels, &certificate, limits).map_err(encode)
    }

    #[wasm_bindgen(js_name = extractPattern)]
    pub fn extract_pattern(&self, options: &str) -> Outcome<WasmPattern> {
        let mut settings = Settings::parse(options)?;
        let mut limits = PatternOptions::default();
        settings.take("maxVertices", &mut limits.flow.max_vertices);
        settings.take("maxFlowWork", &mut limits.flow.max_work);
        settings.take("maxOperations", &mut limits.max_operations);
        settings.take("maxWork", &mut limits.max_work);
        limits.verification = settings.verification()?;
        settings.finish()?;
        let pattern = extract_measurement_pattern(&self.graph_like()?, limits);
        // The search for the flow has a work limit of its own.
        let pattern = pattern.map_err(|error| match error {
            Error::PauliFlowLimit(Some("max_work")) => exceeded(error.code(), "maxFlowWork"),
            _ => encode(error),
        })?;
        Ok(WasmPattern(pattern))
    }
}

/// Handle that owns a measurement pattern.
#[wasm_bindgen]
pub struct WasmPattern(MeasurementPattern);

#[wasm_bindgen]
impl WasmPattern {
    pub fn describe(&self) -> String {
        let pattern = &self.0;
        let resources = pattern.flow().layers.iter().flatten().filter_map(|&id| {
            let qubit = pattern.resource_qubit(id)?;
            Some(format!(r#"["{}",{qubit}]"#, id.index()))
        });
        let flow = pattern.flow();
        format!(
            concat!(
                r#"{{"inputs":{},"outputs":{},"qubits":{},"commands":{},"measurements":{},"#,
                r#""flow":{},"scalar":{},"factor":{},"semantics":"{}"}}"#
            ),
            json_ids(pattern.inputs()),
            json_ids(pattern.outputs()),
            json_list(resources),
            json_list(pattern.commands().iter().map(json_command)),
            json_list(pattern.measurements().iter().map(json_measurement)),
            json_flow(&flow.layers, &flow.corrections),
            json_scalar(pattern.scalar()),
            json_factor(pattern.normalization()),
            semantics_name(pattern.semantics()),
        )
    }

    /// The diagram for the given outcomes, 0 or 1 for each measurement.
    pub fn branch(
        &self,
        outcomes: Vec<u8>,
        corrected: bool,
        max_vertices: Option<u32>,
    ) -> Outcome<WasmGraph> {
        let outcomes: Vec<_> = outcomes.iter().map(|&outcome| outcome != 0).collect();
        let mut limits = DiagramLimits::default();
        if let Some(value) = max_vertices {
            limits.max_vertices = value as usize;
        }
        let diagram = if corrected {
            self.0.corrected_branch(&outcomes, limits)
        } else {
            self.0.postselected_branch(&outcomes, limits)
        };
        let graph = diagram.and_then(|diagram| diagram.to_factored_graph());
        Ok(graph.map_err(encode)?.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_certificates_are_rejected() {
        let g = WasmGraph::new(0);
        assert_eq!(g.validate_gflow("layer ", ""), Ok(()));
        for bad in ["bogus", "layer x", "correct ", "correct 1 2"] {
            let error = g.validate_gflow(bad, "").unwrap_err();
            let code = error.split('|').next().unwrap();
            assert!(
                ["InvalidArgument", "UnknownNode"].contains(&code),
                "{error}"
            );
        }
        assert!(g.find_gflow("maxGates=1").is_err());
        let error = g.find_pauli_flow(vec![], vec!["XY".into()], "");
        assert!(error.is_err_and(|e| e.starts_with("InvalidArgument|")));
    }
}
