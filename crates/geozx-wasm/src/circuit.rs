// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Passes the gates of a circuit to the diagram builder of geozx.

use geozx::circuit::Gate;
use geozx::diagram::{DiagramBuilder, DiagramLimits, Operation};
use geozx::{EuclideanSpace, NodeId, RationalAngle, RationalPhase};
use wasm_bindgen::prelude::*;

use crate::{Outcome, WasmGraph, encode, expected, invalid, parse_integer};

/// A diagram and the number by which its linear map is multiplied to give that of the circuit.
#[wasm_bindgen]
pub struct WasmCircuitGraph {
    graph: Option<WasmGraph>,
    sqrt2_power: String,
    phase: [String; 2],
}

#[wasm_bindgen]
impl WasmCircuitGraph {
    /// Moves the diagram out; a second call returns nothing.
    #[wasm_bindgen(js_name = takeGraph)]
    pub fn take_graph(&mut self) -> Option<WasmGraph> {
        self.graph.take()
    }

    #[wasm_bindgen(js_name = sqrt2Power)]
    pub fn sqrt2_power(&self) -> String {
        self.sqrt2_power.clone()
    }

    /// Numerator and denominator.
    pub fn phase(&self) -> Vec<String> {
        self.phase.to_vec()
    }
}

fn parse_index(text: &str) -> Outcome<usize> {
    text.parse()
        .map_err(|_| invalid(format_args!("not a qubit: {text}")))
}

fn parse_angle(text: &str) -> Outcome<RationalAngle> {
    let (n, d) = text
        .split_once('/')
        .ok_or_else(|| invalid(format_args!("not an angle: {text}")))?;
    RationalAngle::new(parse_integer(n)?, parse_integer(d)?).map_err(encode)
}

pub(crate) fn list<T>(text: &str, parse: impl Fn(&str) -> Outcome<T>) -> Outcome<Vec<T>> {
    text.split(',')
        .filter(|item| !item.is_empty())
        .map(parse)
        .collect()
}

/// Reads a line `name qubits angles`.
pub(crate) fn parse_gate(line: &str) -> Outcome<(&str, Vec<usize>, Vec<RationalAngle>)> {
    let mut fields = line.split(' ');
    let mut field = || fields.next().unwrap_or("");
    let name = field();
    Ok((
        name,
        list(field(), parse_index)?,
        list(field(), parse_angle)?,
    ))
}

/// The operations of a gate, in application order. `q` holds geozx wire IDs.
pub(crate) fn operations(
    name: &str,
    q: &[usize],
    angles: &[RationalAngle],
) -> Outcome<Vec<Operation>> {
    let angle = |n, d| RationalAngle::new(n, d).map_err(encode);
    let phase = |a: RationalAngle| a.phase().map_err(encode);
    let fixed = |n, d| RationalPhase::new(n, d).map_err(encode);
    let z = |qubit, phase| Operation::Gate(Gate::ZPhase { qubit, phase });
    let x = |qubit, phase| Operation::Gate(Gate::XPhase { qubit, phase });
    let h = |qubit| Operation::Gate(Gate::H(qubit));
    let cx = |control, target| Operation::Gate(Gate::Cnot { control, target });
    Ok(match (name, q, angles) {
        ("id", [_], []) | ("barrier", _, []) => vec![],
        ("h", &[q], []) => vec![h(q)],
        ("x", &[q], []) => vec![x(q, fixed(1, 1)?)],
        ("y", &[q], []) => vec![Operation::Y(q)],
        ("z", &[q], []) => vec![z(q, fixed(1, 1)?)],
        ("s", &[q], []) => vec![z(q, fixed(1, 2)?)],
        ("sdg", &[q], []) => vec![z(q, fixed(-1, 2)?)],
        ("t", &[q], []) => vec![z(q, fixed(1, 4)?)],
        ("tdg", &[q], []) => vec![z(q, fixed(-1, 4)?)],
        ("sx", &[q], []) => vec![x(q, fixed(1, 2)?)],
        ("sxdg", &[q], []) => vec![x(q, fixed(-1, 2)?)],
        ("p", &[q], &[a]) => vec![z(q, phase(a)?)],
        ("rx", &[qubit], &[angle]) => vec![Operation::Rx { qubit, angle }],
        ("ry", &[qubit], &[angle]) => vec![Operation::Ry { qubit, angle }],
        ("rz", &[qubit], &[angle]) => vec![Operation::Rz { qubit, angle }],
        ("u2", &[qubit], &[phi, lambda]) => vec![Operation::U3 {
            qubit,
            theta: angle(1, 2)?,
            phi,
            lambda,
        }],
        ("u3", &[qubit], &[theta, phi, lambda]) => vec![Operation::U3 {
            qubit,
            theta,
            phi,
            lambda,
        }],
        ("cx", &[a, b], []) => vec![cx(a, b)],
        // Y = S · X · S†
        ("cy", &[a, b], []) => vec![z(b, fixed(-1, 2)?), cx(a, b), z(b, fixed(1, 2)?)],
        ("cz", &[a, b], []) => vec![Operation::Cz(a, b)],
        // H = ry(π/4) · Z · ry(-π/4)
        ("ch", &[a, b], []) => {
            let ry = |angle| Operation::Ry { qubit: b, angle };
            vec![ry(angle(-1, 4)?), Operation::Cz(a, b), ry(angle(1, 4)?)]
        }
        // √X = H · S · H
        ("csx", &[a, b], []) => {
            let angle = angle(1, 2)?;
            let (controls, target) = (vec![a], b);
            let cs = Operation::ControlledPhase {
                controls,
                target,
                angle,
            };
            vec![h(b), cs, h(b)]
        }
        ("swap", &[a, b], []) => vec![Operation::Swap(a, b)],
        ("crx", &[control, target], &[angle]) => vec![Operation::Crx {
            control,
            target,
            angle,
        }],
        ("cry", &[control, target], &[angle]) => vec![Operation::Cry {
            control,
            target,
            angle,
        }],
        ("crz", &[control, target], &[angle]) => vec![Operation::Crz {
            control,
            target,
            angle,
        }],
        ("cu3", &[control, target], &[theta, phi, lambda]) => vec![Operation::ControlledU {
            control,
            target,
            theta,
            phi,
            lambda,
            gamma: RationalAngle::ZERO,
        }],
        ("cu", &[control, target], &[theta, phi, lambda, gamma]) => vec![Operation::ControlledU {
            control,
            target,
            theta,
            phi,
            lambda,
            gamma,
        }],
        ("rxx", &[a, b], &[angle]) => vec![Operation::Rxx { a, b, angle }],
        ("rzz", &[a, b], &[angle]) => vec![Operation::Rzz { a, b, angle }],
        ("cswap", &[control, a, b], []) => vec![Operation::ControlledSwap { control, a, b }],
        ("mcx", [controls @ .., target], []) => vec![Operation::ControlledX {
            controls: controls.to_vec(),
            target: *target,
        }],
        ("mcp", [controls @ .., target], &[angle]) => vec![Operation::ControlledPhase {
            controls: controls.to_vec(),
            target: *target,
            angle,
        }],
        _ => return Err(invalid(format_args!("unknown gate: {name}"))),
    })
}

/// Approximate memory of a vertex with its edges and its entries in the ID maps.
const VERTEX_BYTES: usize = 512;

/// Grows the WASM memory at once by the space that `vertices` more vertices need.
///
/// The allocator otherwise grows it in small steps, and JavaScript engines may collect garbage
/// at each of them, which takes far longer than the translation of a large circuit.
fn reserve(vertices: usize) {
    let mut space: Vec<u8> = Vec::new();
    // Without the space, the allocator still grows in small steps.
    let _ = space.try_reserve_exact(vertices.saturating_mul(VERTEX_BYTES));
    std::hint::black_box(&space);
}

/// Translates a circuit to a diagram in dimension 0, with inputs and outputs in ascending order
/// of the qubits.
///
/// Each line of `gates` is `name qubits angles`, separated by single spaces, with comma-separated
/// lists of integers and of `numerator/denominator`. The format is internal to the boundary.
#[wasm_bindgen(js_name = circuitGraph)]
pub fn circuit_graph(
    qubits: u32,
    inputs: Vec<u32>,
    gates: &str,
    max_vertices: u32,
) -> Outcome<WasmCircuitGraph> {
    let space = EuclideanSpace::new(0);
    let site = expected(space.standard_site(), "the standard site")?;
    // geozx numbers wires in the order in which they start, including its internal ones.
    let mut wires: Vec<Option<usize>> = vec![None; qubits as usize];
    let mut inputs = inputs;
    inputs.sort_unstable();
    for (wire, &qubit) in inputs.iter().enumerate() {
        let slot = wires.get_mut(qubit as usize);
        *slot.ok_or_else(|| invalid(format_args!("not a qubit: {qubit}")))? = Some(wire);
    }
    let limits = DiagramLimits {
        max_vertices: max_vertices as usize,
    };
    let sites = vec![site; inputs.len()];
    let mut builder = DiagramBuilder::new(space, sites, limits).map_err(encode)?;

    let mut reserved = 4096;
    for line in gates.lines() {
        if builder.node_count() >= reserved {
            reserve(reserved);
            reserved *= 2;
        }
        let (name, operands, angles) = parse_gate(line)?;
        if let ("init", &[qubit]) = (name, operands.as_slice()) {
            let wire = builder.prepare_zero(site).map_err(encode)?;
            let slot = wires.get_mut(qubit);
            *slot.ok_or_else(|| invalid(format_args!("not a qubit: {qubit}")))? = Some(wire);
            continue;
        }
        if name == "barrier" {
            continue; // it may name qubits that do not exist
        }
        let wire = |&qubit: &usize| {
            let wire = wires.get(qubit).copied().flatten();
            wire.ok_or_else(|| invalid(format_args!("qubit {qubit} does not exist")))
        };
        let on = operands.iter().map(wire).collect::<Outcome<Vec<_>>>()?;
        if let ("term", &[wire]) = (name, on.as_slice()) {
            builder.project_zero(wire).map_err(encode)?;
            wires[operands[0]] = None;
            continue;
        }
        for operation in operations(name, &on, &angles)? {
            builder.append(operation).map_err(encode)?;
        }
    }

    let diagram = builder.finish();
    let positions = diagram.output_qubits().to_vec();
    let (mut graph, factor) = diagram.into_parts();
    let ends = graph.outputs();
    let output = |wire: usize| -> Outcome<NodeId> {
        let position = positions.binary_search(&wire).ok();
        expected(position.map(|i| ends[i]), "the output of a wire")
    };
    let outputs = wires.iter().flatten().map(|&wire| output(wire));
    let outputs = outputs.collect::<Outcome<Vec<_>>>()?;
    let inputs = graph.inputs().to_vec();
    graph.set_boundaries(inputs, outputs).map_err(encode)?;
    Ok(WasmCircuitGraph {
        graph: Some(graph.into()),
        sqrt2_power: factor.sqrt2_power.to_string(),
        phase: [factor.phase.numerator(), factor.phase.denominator()].map(|n| n.to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_gates_are_rejected() {
        let code = |gates: &str| {
            circuit_graph(2, vec![0], gates, 100)
                .err()
                .unwrap_or_default()
        };
        for bad in [
            "", "bogus 0", "h", "h 0,0", "h 1", "h 9", "h x", "rz 0", "rz 0 1", "h 0 1/2", "init 9",
        ] {
            let gates = format!("h 0\n{bad}\n");
            assert!(code(&gates).starts_with("InvalidArgument|"), "{bad}");
        }
        assert!(code("rz 0 1/0").starts_with("ZeroDenominator|"));
        assert!(code(&"x 0\n".repeat(99)).starts_with("ConstructionLimit:maxVertices|"));
        assert_eq!(code("barrier 0,1\nid 0"), "");
    }

    #[test]
    fn outputs_follow_the_qubits_and_not_the_order_of_creation() {
        // Qubit 0 starts after qubit 1, and the controlled gate uses internal wires.
        let gates = "init 0\nmcx 1,2,3,0\nx 0";
        let mut result = circuit_graph(4, vec![1, 2, 3], gates, 1000).unwrap();
        let graph = result.take_graph().unwrap();
        assert!(result.take_graph().is_none());
        let first = graph.graph.outputs()[0];
        let edge = graph
            .graph
            .edges()
            .find(|(_, e)| e.endpoints.contains(&first));
        let [a, b] = edge.unwrap().1.endpoints;
        let other = graph.graph.node(if a == first { b } else { a }).unwrap();
        assert_eq!(other.phase, Some(RationalPhase::new(1, 1).unwrap()));
    }
}
