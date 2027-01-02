// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Passes diagrams and circuits to the whole-diagram simplification of geozx, and to what builds on
//! it: extraction, phase teleportation, equivalence and exact amplitudes.
//!
//! Options and gates have the formats described in `optimize.rs`.

use geozx::numeric::{Complex64, evaluate_complex};
use geozx::optimization::{CircuitCost, circuit_cost, optimize_local};
use geozx::pauli_synthesis::{PauliSynthesisOptions, synthesize_pauli_rotations};
use geozx::phase_teleportation::{TeleportationOptions, teleport_phases};
use geozx::program::Program;
use geozx::rewrite::{SemanticVerification, Verification};
use geozx::simplify::{
    DecompositionLimits, DecompositionReport, DiagramEquivalence, Equivalence, Level,
    SimplifyOptions, amplitude, check_diagram_equivalence, check_equivalence, evaluate_closed,
    extract_program, simplify,
};
use geozx::t_reduction::{TReductionOptions, reduce_t_count};
use wasm_bindgen::prelude::*;

use crate::optimize::{Settings, count, read_operations, read_program, write_gates};
use crate::{
    Outcome, WasmGraph, encode, evaluation_limits, invalid, json_factor, json_list, json_scalar,
    json_string, semantics_name, variant_name,
};

fn parse_level(text: &str) -> Outcome<Level> {
    Ok(match text {
        "interior" => Level::Interior,
        "clifford" => Level::Clifford,
        "full" => Level::Full,
        "thirdOrder" => Level::ThirdOrder,
        _ => return Err(invalid(format_args!("unknown level: {text}"))),
    })
}

fn json_cost(cost: CircuitCost) -> String {
    format!(
        r#"{{"gates":{},"cnots":{},"depth":{}}}"#,
        cost.gates, cost.cnots, cost.depth
    )
}

fn json_decomposition(report: DecompositionReport) -> String {
    format!(
        r#"{{"value":{},"terms":{}}}"#,
        json_scalar(report.value),
        report.terms
    )
}

fn decomposition(mut settings: Settings) -> Outcome<DecompositionLimits> {
    let mut limits = DecompositionLimits::default();
    settings.take("maxTerms", &mut limits.max_terms);
    settings.take("maxWork", &mut limits.max_work);
    settings.finish()?;
    Ok(limits)
}

/// A simplified diagram and the report on it.
#[wasm_bindgen]
pub struct WasmReduced {
    graph: Option<WasmGraph>,
    report: String,
}

#[wasm_bindgen]
impl WasmReduced {
    /// Moves the diagram out; a second call returns nothing.
    #[wasm_bindgen(js_name = takeGraph)]
    pub fn take_graph(&mut self) -> Option<WasmGraph> {
        self.graph.take()
    }

    pub fn report(&self) -> String {
        self.report.clone()
    }
}

#[wasm_bindgen]
impl WasmGraph {
    /// Simplifies the whole diagram into a new one, whose IDs are unrelated to those of this one.
    #[wasm_bindgen(js_name = simplifyLevel)]
    pub fn simplify_level(&self, level: &str, options: &str) -> Outcome<WasmReduced> {
        let mut settings = Settings::parse(options)?;
        let mut limits = SimplifyOptions {
            level: parse_level(level)?,
            ..SimplifyOptions::default()
        };
        settings.take("maxSteps", &mut limits.max_steps);
        settings.take("maxWork", &mut limits.max_work);
        limits.verification = settings.verification()?;
        settings.finish()?;
        let result = simplify(&self.graph, limits).map_err(encode)?;
        let rules = result.rules.iter();
        let rules = rules.map(|(&rule, n)| format!(r#"["{}",{n}]"#, variant_name(rule)));
        let report = format!(
            concat!(
                r#"{{"rules":{},"stop":"{}","nonCliffordBefore":{},"nonCliffordAfter":{},"#,
                r#""semantics":"{}"}}"#
            ),
            json_list(rules),
            variant_name(result.stop),
            result.non_clifford_before,
            result.non_clifford_after,
            semantics_name(result.semantics),
        );
        Ok(WasmReduced {
            graph: Some(result.graph.into_graph().into()),
            report,
        })
    }

    /// Extracts a circuit from an ordinary diagram.
    #[wasm_bindgen(js_name = extractProgram)]
    pub fn extract_program(&self, options: &str) -> Outcome<String> {
        let mut settings = Settings::parse(options)?;
        let limits = settings.program_limits();
        let mut max_work = SimplifyOptions::default().max_work;
        settings.take("maxWork", &mut max_work);
        let check = settings.verification()?;
        settings.finish()?;
        let program = extract_program(&self.graph, limits, max_work, check).map_err(encode)?;
        let semantics = match check {
            geozx::rewrite::Verification::Exact(_) => SemanticVerification::Exact,
            geozx::rewrite::Verification::NotRequested => SemanticVerification::NotRequested,
        };
        Ok(format!(
            r#"{{"qubits":{},"gates":{},"scalar":{},"factor":{},"semantics":"{}"}}"#,
            program.qubits(),
            json_string(&write_gates(program.gates())),
            json_scalar(program.scalar()),
            json_factor(program.factor()),
            semantics_name(semantics),
        ))
    }

    /// The number that a diagram without inputs and outputs stands for.
    #[wasm_bindgen(js_name = closedValue)]
    pub fn closed_value(&self, options: &str) -> Outcome<String> {
        let limits = decomposition(Settings::parse(options)?)?;
        let report = evaluate_closed(&self.graph, limits).map_err(encode)?;
        Ok(json_decomposition(report))
    }

    /// Compares the linear maps of two diagrams in which qubits can start or end.
    #[wasm_bindgen(js_name = graphEquivalence)]
    pub fn graph_equivalence(&self, second: &WasmGraph, options: &str) -> Outcome<String> {
        let limits = decomposition(Settings::parse(options)?)?;
        let result = check_diagram_equivalence(&self.graph, &second.graph, limits);
        Ok(match result.map_err(encode)? {
            DiagramEquivalence::Equal => r#"{"type":"equal"}"#.into(),
            DiagramEquivalence::Different => r#"{"type":"different"}"#.into(),
            DiagramEquivalence::Undecided => r#"{"type":"undecided"}"#.into(),
            DiagramEquivalence::Proportional {
                numerator,
                denominator,
                factor,
            } => format!(
                r#"{{"type":"proportional","numerator":{},"denominator":"{denominator}","factor":{}}}"#,
                json_scalar(numerator),
                json_factor(factor)
            ),
        })
    }

    /// The linear map in floating point: real and imaginary parts in turn, in row-major order.
    #[wasm_bindgen(js_name = evaluateApproximate)]
    pub fn evaluate_approximate(
        &self,
        max_edges: Option<u32>,
        max_entries: Option<u32>,
        max_work: Option<u32>,
    ) -> Outcome<Vec<f64>> {
        let limits = evaluation_limits(max_edges, max_entries, max_work);
        let matrix = evaluate_complex(&self.graph, limits).map_err(encode)?;
        let parts = |z: &Complex64| [z.re, z.im];
        Ok(matrix.data().iter().flat_map(parts).collect())
    }
}

/// Merges phases of a circuit that the simplification of its diagram finds to act together.
#[wasm_bindgen(js_name = teleportPhases)]
pub fn teleport(qubits: u32, gates: &str, options: &str) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let mut limits = TeleportationOptions {
        limits: settings.program_limits(),
        ..TeleportationOptions::default()
    };
    settings.take("maxWork", &mut limits.max_work);
    limits.verification = settings.verification()?;
    settings.finish()?;
    let program = read_program(qubits, gates, limits.limits)?;
    let report = teleport_phases(&program, limits).map_err(encode)?;
    Ok(format!(
        concat!(
            r#"{{"gates":{},"factor":{},"nonCliffordBefore":{},"nonCliffordAfter":{},"#,
            r#""stop":"{}","semantics":"{}"}}"#
        ),
        json_string(&write_gates(report.program.gates())),
        json_factor(report.program.factor()),
        report.non_clifford_before,
        report.non_clifford_after,
        variant_name(report.stop),
        semantics_name(report.semantics),
    ))
}

/// Cancels and merges neighboring gates.
#[wasm_bindgen(js_name = optimizeLocal)]
pub fn local(qubits: u32, gates: &str, options: &str) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let limits = settings.program_limits();
    settings.finish()?;
    let program = read_program(qubits, gates, limits)?;
    let report = optimize_local(&program, limits).map_err(encode)?;
    Ok(format!(
        r#"{{"gates":{},"factor":{},"before":{},"after":{}}}"#,
        json_string(&write_gates(report.program.gates())),
        json_factor(report.program.factor()),
        json_cost(report.before),
        json_cost(report.after),
    ))
}

/// Lowers the number of T gates within blocks of CNOTs and Z phases.
#[wasm_bindgen(js_name = reduceTCount)]
pub fn reduce_t(qubits: u32, gates: &str, options: &str) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let mut limits = TReductionOptions {
        limits: settings.program_limits(),
        ..TReductionOptions::default()
    };
    settings.take("maxWork", &mut limits.max_work);
    limits.verify = matches!(settings.verification()?, Verification::Exact(_));
    settings.finish()?;
    let program = read_program(qubits, gates, limits.limits)?;
    let report = reduce_t_count(&program, limits).map_err(encode)?;
    Ok(format!(
        concat!(
            r#"{{"gates":{},"factor":{},"nonCliffordBefore":{},"nonCliffordAfter":{},"#,
            r#""blocks":{},"replacedBlocks":{},"complete":{},"semantics":"{}"}}"#
        ),
        json_string(&write_gates(report.program.gates())),
        json_factor(report.program.factor()),
        report.non_clifford_before,
        report.non_clifford_after,
        report.blocks,
        report.replaced_blocks,
        report.complete,
        semantics_name(report.semantics),
    ))
}

/// Rebuilds a circuit from its rotations about Pauli axes.
#[wasm_bindgen(js_name = synthesizeRotations)]
pub fn synthesize(qubits: u32, gates: &str, options: &str) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let mut limits = PauliSynthesisOptions {
        limits: settings.program_limits(),
        ..PauliSynthesisOptions::default()
    };
    settings.take("window", &mut limits.window);
    settings.take("maxWork", &mut limits.max_work);
    settings.finish()?;
    let program = read_program(qubits, gates, limits.limits)?;
    let report = synthesize_pauli_rotations(&program, limits).map_err(encode)?;
    Ok(format!(
        concat!(
            r#"{{"gates":{},"scalar":{},"factor":{},"rotations":{},"cnotCountBefore":{},"#,
            r#""cnotCountAfter":{},"replaced":{},"complete":{}}}"#
        ),
        json_string(&write_gates(report.program.gates())),
        json_scalar(report.program.scalar()),
        json_factor(report.program.factor()),
        report.rotations,
        report.cnot_before,
        report.cnot_after,
        report.replaced,
        report.complete,
    ))
}

/// Translates a circuit to H, CNOT, and Z and X phases, and counts them. With the option
/// `ancillas`, that many qubits in the state 0 follow the others.
#[wasm_bindgen(js_name = basicGates)]
pub fn basic_gates(qubits: u32, gates: &str, options: &str) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let limits = settings.program_limits();
    let ancillas = settings.optional("ancillas");
    settings.finish()?;
    let program = match ancillas {
        None => read_program(qubits, gates, limits)?,
        Some(ancillas) => {
            let operations = read_operations(gates)?;
            let qubits = qubits as usize;
            Program::from_operations_with_ancillas(qubits, &operations, ancillas as usize, limits)
                .map_err(encode)?
        }
    };
    Ok(format!(
        r#"{{"gates":{},"factor":{},"cost":{},"tCount":{}}}"#,
        json_string(&write_gates(program.gates())),
        json_factor(program.factor()),
        json_cost(circuit_cost(&program)),
        count(program.t_count()),
    ))
}

#[wasm_bindgen(js_name = checkEquivalence)]
pub fn equivalence(
    qubits: u32,
    first: &str,
    other_qubits: u32,
    second: &str,
    options: &str,
) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let limits = settings.program_limits();
    let mut max_work = SimplifyOptions::default().max_work;
    settings.take("maxWork", &mut max_work);
    settings.finish()?;
    let first = read_program(qubits, first, limits)?;
    let second = read_program(other_qubits, second, limits)?;
    let result = check_equivalence(&first, &second, max_work).map_err(encode)?;
    Ok(match result {
        Equivalence::Equal => r#"{"type":"equal"}"#.into(),
        Equivalence::Different => r#"{"type":"different"}"#.into(),
        Equivalence::Undecided => r#"{"type":"undecided"}"#.into(),
        Equivalence::Proportional(scalar, factor) => format!(
            r#"{{"type":"proportional","scalar":{},"factor":{}}}"#,
            json_scalar(scalar),
            json_factor(factor)
        ),
    })
}

/// The entry of the matrix of a circuit in the given column and row. The bits are `0` and `1`,
/// with qubit 0 first.
#[wasm_bindgen(js_name = circuitAmplitude)]
pub fn circuit_amplitude(
    qubits: u32,
    gates: &str,
    input: &str,
    output: &str,
    options: &str,
) -> Outcome<String> {
    let mut settings = Settings::parse(options)?;
    let program_limits = settings.program_limits();
    let limits = decomposition(settings)?;
    let bits = |text: &str| -> Outcome<Vec<bool>> {
        let bit = |c| match c {
            '0' => Ok(false),
            '1' => Ok(true),
            _ => Err(invalid(format_args!("not a bit: {c}"))),
        };
        text.chars().map(bit).collect()
    };
    let program = read_program(qubits, gates, program_limits)?;
    let report = amplitude(&program, &bits(input)?, &bits(output)?, limits);
    Ok(json_decomposition(report.map_err(encode)?))
}
