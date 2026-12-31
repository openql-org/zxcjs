// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Passes diagrams and circuits to the simplification, extraction, optimization and routing of
//! geozx.
//!
//! Options arrive as `name=value` items separated by spaces. `exact` is 0 or 1, the limits of the
//! exact comparison start with `evaluation.`, and omitted limits take the geozx defaults. Gates
//! have the format of `circuit_graph`. Both formats are internal to the boundary.

use std::collections::BTreeMap;
use std::fmt::Write;

use geozx::circuit::Gate;
use geozx::diagram::Operation;
use geozx::extraction::{ExtractedCircuit, ExtractionOptions, extract};
use geozx::graph_gadget::{GraphGadgetOptions, GraphGadgetStep, fuse_phase_gadgets};
use geozx::graphlike::{
    GraphLike, GraphLikeLimits, GraphLikeReductionReport, GraphLikeReport, normalize,
};
use geozx::phase_gadget::{
    PhaseOptimizationOptions, PhaseOptimizationPolicy, optimize_phase_blocks,
};
use geozx::program::{Program, ProgramLimits};
use geozx::rewrite::Verification;
use geozx::routing::{CouplingLimits, CouplingMap, RoutingOptions, route};
use geozx::{EvaluationLimits, RationalPhase};
use wasm_bindgen::prelude::*;

use crate::circuit::{operations, parse_gate};
use crate::{
    Outcome, WasmGraph, encode, invalid, json_factor, json_ids, json_list, json_scalar,
    json_string, semantics_name, variant_name, verification,
};

pub(crate) struct Settings<'a>(BTreeMap<&'a str, u32>);

impl<'a> Settings<'a> {
    pub(crate) fn parse(text: &'a str) -> Outcome<Self> {
        let item = |item: &'a str| {
            let (name, value) = item.split_once('=')?;
            Some((name, value.parse().ok()?))
        };
        let items = text.split_whitespace().map(item).collect::<Option<_>>();
        items
            .map(Settings)
            .ok_or_else(|| invalid(format_args!("malformed options: {text}")))
    }

    pub(crate) fn take(&mut self, name: &str, limit: &mut usize) {
        if let Some(value) = self.0.remove(name) {
            *limit = value as usize;
        }
    }

    pub(crate) fn optional(&mut self, name: &str) -> Option<u32> {
        self.0.remove(name)
    }

    pub(crate) fn verification(&mut self) -> Outcome<Verification> {
        let mut limits = EvaluationLimits::default();
        self.take("evaluation.maxEdges", &mut limits.max_edges);
        self.take("evaluation.maxEntries", &mut limits.max_entries);
        self.take("evaluation.maxWork", &mut limits.max_work);
        let exact = self.0.remove("exact");
        let exact = exact.ok_or_else(|| invalid("the option `exact` is missing"))?;
        Ok(verification(exact != 0, limits))
    }

    pub(crate) fn program_limits(&mut self) -> ProgramLimits {
        let mut limits = ProgramLimits::default();
        self.take("maxQubits", &mut limits.max_qubits);
        self.take("maxGates", &mut limits.max_gates);
        limits
    }

    /// The options of circuit extraction, which must be the only ones.
    pub(crate) fn extraction(mut self) -> Outcome<ExtractionOptions> {
        let mut limits = ExtractionOptions::default();
        self.take("maxVertices", &mut limits.max_vertices);
        self.take("maxGates", &mut limits.max_gates);
        self.take("maxWork", &mut limits.max_work);
        limits.verification = self.verification()?;
        self.finish()?;
        Ok(limits)
    }

    /// Rejects options that the operation does not have.
    pub(crate) fn finish(self) -> Outcome<()> {
        match self.0.keys().next() {
            Some(name) => Err(invalid(format_args!("unknown option: {name}"))),
            None => Ok(()),
        }
    }
}

fn json_step(step: &GraphLikeReport) -> String {
    format!(
        r#"{{"removedVertices":{},"scalarBefore":{},"scalarAfter":{},"factorBefore":{},"factorAfter":{},"semantics":"{}"}}"#,
        json_ids(&step.removed),
        json_scalar(step.scalar_before),
        json_scalar(step.scalar_after),
        json_factor(step.factor_before),
        json_factor(step.factor_after),
        semantics_name(step.semantics),
    )
}

pub(crate) fn json_reduction(report: &GraphLikeReductionReport) -> String {
    let steps = json_list(report.steps.iter().map(json_step));
    let stop = variant_name(report.stop);
    format!(r#"{{"stop":"{stop}","steps":{steps}}}"#)
}

fn json_gadget_step(step: &GraphGadgetStep) -> String {
    let phase = |p: RationalPhase| format!(r#"["{}","{}"]"#, p.numerator(), p.denominator());
    format!(
        concat!(
            r#"{{"support":{},"removedVertices":{},"leaf":{},"phasesBefore":{},"#,
            r#""phaseAfter":{},"scalarBefore":{},"scalarAfter":{},"factorBefore":{},"factorAfter":{}}}"#
        ),
        json_ids(&step.support),
        json_ids(&step.removed),
        json_ids(step.retained_leaf.as_slice()),
        json_list(step.phases_before.into_iter().map(phase)),
        phase(step.phase_after),
        json_scalar(step.scalar_before),
        json_scalar(step.scalar_after),
        json_factor(step.factor_before),
        json_factor(step.factor_after),
    )
}

/// One gate per line, under the names that zxcjs uses.
pub(crate) fn write_gates(gates: &[Gate]) -> String {
    let mut text = String::new();
    for &gate in gates {
        let _ = match gate {
            Gate::H(q) => writeln!(text, "h {q}"),
            Gate::Cnot { control, target } => writeln!(text, "cx {control},{target}"),
            Gate::ZPhase { qubit, phase } => match (phase.numerator(), phase.denominator()) {
                (1, 1) => writeln!(text, "z {qubit}"),
                (1, 2) => writeln!(text, "s {qubit}"),
                (3, 2) => writeln!(text, "sdg {qubit}"),
                (1, 4) => writeln!(text, "t {qubit}"),
                (7, 4) => writeln!(text, "tdg {qubit}"),
                (n, d) => writeln!(text, "p {qubit} {n}/{d}"),
            },
            Gate::XPhase { qubit, phase } => match (phase.numerator(), phase.denominator()) {
                (1, 1) => writeln!(text, "x {qubit}"),
                (1, 2) => writeln!(text, "sx {qubit}"),
                (3, 2) => writeln!(text, "sxdg {qubit}"),
                (n, d) => writeln!(text, "h {qubit}\np {qubit} {n}/{d}\nh {qubit}"),
            },
        };
    }
    text
}

pub(crate) fn json_extracted(circuit: &ExtractedCircuit) -> String {
    format!(
        r#"{{"qubits":{},"gates":{},"scalar":{},"factor":{},"semantics":"{}"}}"#,
        circuit.sites().len(),
        json_string(&write_gates(circuit.gates())),
        json_scalar(circuit.scalar()),
        json_factor(circuit.factor()),
        semantics_name(circuit.semantics),
    )
}

pub(crate) fn read_operations(gates: &str) -> Outcome<Vec<Operation>> {
    let mut list = Vec::new();
    for line in gates.lines() {
        let (name, operands, angles) = parse_gate(line)?;
        list.extend(operations(name, &operands, &angles)?);
    }
    Ok(list)
}

pub(crate) fn read_program(qubits: u32, gates: &str, limits: ProgramLimits) -> Outcome<Program> {
    Program::from_operations(qubits as usize, &read_operations(gates)?, limits).map_err(encode)
}

pub(crate) fn count(value: Option<usize>) -> String {
    value.map_or("null".into(), |n| n.to_string())
}

impl WasmGraph {
    pub(crate) fn graph_like(&self) -> Outcome<GraphLike> {
        GraphLike::new(self.graph.clone()).map_err(encode)
    }
}

#[wasm_bindgen]
impl WasmGraph {
    /// Brings the diagram to graph-like form.
    pub fn normalize(&mut self, options: &str) -> Outcome<()> {
        let mut settings = Settings::parse(options)?;
        let mut limits = GraphLikeLimits::default();
        settings.take("maxVertices", &mut limits.max_vertices);
        settings.take("maxEdges", &mut limits.max_edges);
        settings.take("maxSteps", &mut limits.max_steps);
        let check = settings.verification()?;
        settings.finish()?;
        let result = normalize(&self.graph, limits, check).map_err(encode)?;
        *self = result.into_graph().into();
        Ok(())
    }

    #[wasm_bindgen(js_name = localComplement)]
    pub fn local_complement(&mut self, vertex: u64, options: &str) -> Outcome<String> {
        let mut settings = Settings::parse(options)?;
        let check = settings.verification()?;
        settings.finish()?;
        let node = self.node_id(vertex)?;
        let mut graph = self.graph_like()?;
        let report = graph.local_complement(node, check).map_err(encode)?;
        *self = graph.into_graph().into();
        Ok(json_step(&report))
    }

    pub fn pivot(&mut self, first: u64, second: u64, options: &str) -> Outcome<String> {
        let mut settings = Settings::parse(options)?;
        let check = settings.verification()?;
        settings.finish()?;
        let (u, v) = (self.node_id(first)?, self.node_id(second)?);
        let mut graph = self.graph_like()?;
        let report = graph.pivot(u, v, check).map_err(encode)?;
        *self = graph.into_graph().into();
        Ok(json_step(&report))
    }

    /// Removes internal vertices by local complementation and pivoting.
    pub fn reduce(&mut self, max_steps: u32, options: &str) -> Outcome<String> {
        let mut settings = Settings::parse(options)?;
        let check = settings.verification()?;
        settings.finish()?;
        let mut graph = self.graph_like()?;
        let report = graph.reduce(max_steps as usize, check).map_err(encode)?;
        *self = graph.into_graph().into();
        Ok(json_reduction(&report))
    }

    #[wasm_bindgen(js_name = fusePhaseGadgets)]
    pub fn fuse_phase_gadgets(&mut self, options: &str) -> Outcome<String> {
        let mut settings = Settings::parse(options)?;
        let mut limits = GraphGadgetOptions::default();
        settings.take("maxVertices", &mut limits.max_vertices);
        settings.take("maxEdges", &mut limits.max_edges);
        settings.take("maxSteps", &mut limits.max_steps);
        settings.take("maxWork", &mut limits.max_work);
        limits.verification = settings.verification()?;
        settings.finish()?;
        let report = fuse_phase_gadgets(&self.graph_like()?, limits).map_err(encode)?;
        let steps = json_list(report.steps.iter().map(json_gadget_step));
        let stop = variant_name(report.stop);
        let semantics = semantics_name(report.semantics);
        *self = report.graph.into_graph().into();
        Ok(format!(
            r#"{{"stop":"{stop}","steps":{steps},"semantics":"{semantics}"}}"#
        ))
    }

    /// Extracts a circuit from a graph-like diagram.
    #[wasm_bindgen(js_name = extractCircuit)]
    pub fn extract_circuit(&self, options: &str) -> Outcome<String> {
        let limits = Settings::parse(options)?.extraction()?;
        let result = extract(&self.graph_like()?, limits).map_err(encode)?;
        Ok(json_extracted(&result))
    }
}

#[wasm_bindgen(js_name = optimizePhaseBlocks)]
pub fn optimize_phases(qubits: u32, gates: &str, policy: &str, options: &str) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let mut limits = PhaseOptimizationOptions {
        limits: settings.program_limits(),
        policy: match policy {
            "nonIncreasingCnot" => PhaseOptimizationPolicy::NonIncreasingCnot,
            "tCountThenCnot" => PhaseOptimizationPolicy::TCountThenCnot,
            "always" => PhaseOptimizationPolicy::Always,
            _ => return Err(invalid(format_args!("unknown policy: {policy}"))),
        },
        ..PhaseOptimizationOptions::default()
    };
    settings.take("maxWork", &mut limits.max_work);
    limits.verification = settings.verification()?;
    settings.finish()?;
    let program = read_program(qubits, gates, limits.limits)?;
    let report = optimize_phase_blocks(&program, limits).map_err(encode)?;
    Ok(format!(
        concat!(
            r#"{{"gates":{},"factor":{},"mergedPhases":{},"cnotCountBefore":{},"cnotCountAfter":{},"#,
            r#""tCountBefore":{},"tCountAfter":{},"semantics":"{}"}}"#
        ),
        json_string(&write_gates(report.program.gates())),
        json_factor(report.program.factor()),
        report.merged_phases,
        report.cnot_count_before,
        report.cnot_count_after,
        count(report.t_count_before),
        count(report.t_count_after),
        semantics_name(report.semantics),
    ))
}

/// `couplings` holds pairs of qubits: control and target when `directed` is set.
#[wasm_bindgen(js_name = routeCircuit)]
pub fn route_circuit(
    qubits: u32,
    gates: &str,
    couplings: Vec<u32>,
    directed: bool,
    options: &str,
) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let mut limits = RoutingOptions {
        limits: settings.program_limits(),
        ..RoutingOptions::default()
    };
    settings.take("maxWork", &mut limits.max_work);
    limits.verification = settings.verification()?;
    settings.finish()?;
    let (pairs, rest) = couplings.as_chunks::<2>();
    if !rest.is_empty() {
        return Err(invalid("a coupling needs two qubits"));
    }
    let pairs: Vec<_> = pairs
        .iter()
        .map(|&[a, b]| (a as usize, b as usize))
        .collect();
    let program = read_program(qubits, gates, limits.limits)?;
    let build = if directed {
        CouplingMap::new_directed
    } else {
        CouplingMap::new
    };
    // The limits of the program and the given list bound the size of the map.
    let size = CouplingLimits {
        max_qubits: limits.limits.max_qubits,
        max_edges: pairs.len(),
    };
    let map = build(qubits as usize, &pairs, size).map_err(encode)?;
    let report = route(&program, &map, limits).map_err(encode)?;
    Ok(format!(
        concat!(
            r#"{{"gates":{},"factor":{},"swaps":{},"directionReversals":{},"addedHadamards":{},"#,
            r#""cnotCountBefore":{},"cnotCountAfter":{},"semantics":"{}"}}"#
        ),
        json_string(&write_gates(report.program.gates())),
        json_factor(report.program.factor()),
        report.swaps,
        report.direction_reversals,
        report.added_hadamards,
        report.cnot_before,
        report.cnot_after,
        semantics_name(report.semantics),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_are_checked() {
        let mut g = WasmGraph::new(0);
        assert_eq!(
            g.normalize("exact=1 maxSteps=5 evaluation.maxWork=9"),
            Ok(())
        );
        for bad in ["", "exact", "exact=", "exact=-1", "exact=1 maxGates=1"] {
            let error = g.normalize(bad).unwrap_err();
            assert!(error.starts_with("InvalidArgument|"), "{bad}: {error}");
        }
    }

    #[test]
    fn gates_keep_their_names_and_angles() {
        let text = "h 0\nx 1\nsx 0\nsxdg 0\nz 0\ns 1\nsdg 0\nt 0\ntdg 0\np 1 5/7\ncx 1,0\n";
        let program = read_program(2, text, ProgramLimits::default()).unwrap();
        assert_eq!(program.gates().len(), 11);
        assert_eq!(write_gates(program.gates()), text);
        let phase = RationalPhase::new(1, 3).unwrap();
        let gate = Gate::XPhase { qubit: 2, phase };
        assert_eq!(write_gates(&[gate]), "h 2\np 2 1/3\nh 2\n");
    }

    #[test]
    fn id_maps_follow_the_new_diagram() {
        let result = crate::circuit::circuit_graph(2, vec![0, 1], "h 0\ncx 0,1\ns 1\nh 1\nt 0", 99);
        let mut g = result.unwrap().take_graph().unwrap();
        g.normalize("exact=1").unwrap();
        g.reduce(99, "exact=1").unwrap();
        g.fuse_phase_gadgets("exact=1").unwrap();
        let rebuilt = WasmGraph::from(g.graph.clone());
        assert_eq!((&g.nodes, &g.edges), (&rebuilt.nodes, &rebuilt.edges));
    }
}
