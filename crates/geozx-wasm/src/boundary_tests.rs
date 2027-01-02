// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Calls every function that JavaScript can call, with results that follow from the definitions
//! of the generators and with arguments that must be rejected.

use geozx::rewrite::RuleId;

use crate::analysis::{
    basic_gates, circuit_amplitude, equivalence, local, reduce_t, synthesize, teleport,
};
use crate::circuit::circuit_graph;
use crate::metric::{WasmLabels, WasmPlacedState};
use crate::optimize::{optimize_phases, route_circuit};
use crate::{Outcome, WasmGraph, expected};

const EXACT: &str = "exact=1";
const ONE: &str = r#"["1","0","0","0","0"]"#;
const ZERO: &str = r#"["0","0","0","0","0"]"#;

fn code<T>(result: Outcome<T>) -> String {
    let error = result.err().expect("an error");
    error.split('|').next().unwrap().into()
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

/// Checks that the JSON text holds all the parts.
fn assert_has(json: &str, parts: &[&str]) {
    for part in parts {
        assert!(json.contains(part), "{part} is not in {json}");
    }
}

fn spider(g: &mut WasmGraph, kind: &str, site: u64, n: &str, d: &str) -> u64 {
    g.add_vertex(kind, site, Some(n.into()), Some(d.into()))
        .unwrap()
}

/// A wire from an input to an output through one vertex, all at the same site.
fn wire(dimension: u32, kind: &str) -> (WasmGraph, [u64; 3]) {
    let mut g = WasmGraph::new(dimension);
    let site = g
        .standard_site()
        .unwrap_or_else(|| g.add_site(vec![0.; dimension as usize]).unwrap());
    let i = g.add_vertex("boundary", site, None, None).unwrap();
    let v = match kind {
        "Z" | "X" => spider(&mut g, kind, site, "0", "1"),
        _ => g.add_vertex(kind, site, None, None).unwrap(),
    };
    let o = g.add_vertex("boundary", site, None, None).unwrap();
    g.add_edge(i, v, "plain").unwrap();
    g.add_edge(v, o, "plain").unwrap();
    g.set_boundaries(vec![i], vec![o]).unwrap();
    (g, [i, v, o])
}

fn diagram(qubits: u32, gates: &str) -> WasmGraph {
    let inputs = (0..qubits).collect();
    let mut result = circuit_graph(qubits, inputs, gates, 10_000).unwrap();
    result.take_graph().unwrap()
}

fn graph_like(qubits: u32, gates: &str) -> WasmGraph {
    let mut g = diagram(qubits, gates);
    g.normalize(EXACT).unwrap();
    g
}

fn matrix(g: &WasmGraph) -> String {
    g.evaluate(None, None, None).unwrap()
}

#[test]
fn versions_and_translated_circuits() {
    assert_eq!(crate::abi_version(), 11);
    let mut result = circuit_graph(1, vec![0], "rz 0 1/2", 100).unwrap();
    // rz(π/2) = exp(-iπ/4) · diag(1, i)
    assert_eq!(result.sqrt2_power(), "0");
    assert_eq!(result.phase(), ["7", "4"]);
    let g = result.take_graph().unwrap();
    let i = r#"["0","0","1","0","0"]"#;
    let expected = format!(r#"{{"inputs":1,"outputs":1,"data":[{ONE},{ZERO},{ZERO},{i}]}}"#);
    assert_eq!(matrix(&g), expected);
}

#[test]
fn every_gate_has_the_matrix_of_its_definition() {
    // Each line is a gate and gates with the same matrix, up to a global factor.
    for (qubits, gate, same) in [
        (1, "id 0", ""),
        (1, "barrier 0", ""),
        (1, "y 0", "z 0\nx 0"),
        (1, "s 0", "t 0\nt 0"),
        (1, "sdg 0", "tdg 0\ntdg 0"),
        (1, "sx 0", "h 0\ns 0\nh 0"),
        (1, "sxdg 0", "h 0\nsdg 0\nh 0"),
        (1, "p 0 1/2", "s 0"),
        (1, "rx 0 1/2", "sx 0"),
        (1, "ry 0 1/1", "y 0"),
        (1, "u2 0 0/1,1/1", "h 0"),
        (1, "u3 0 1/1,0/1,1/1", "x 0"),
        (2, "cy 0,1", "sdg 1\ncx 0,1\ns 1"),
        (2, "cz 0,1", "h 1\ncx 0,1\nh 1"),
        (2, "ch 0,1\nch 0,1", ""),
        (2, "csx 0,1\ncsx 0,1", "cx 0,1"),
        (2, "swap 0,1", "cx 0,1\ncx 1,0\ncx 0,1"),
        (2, "crx 0,1 2/1", "z 0"),
        (2, "cry 0,1 2/1", "z 0"),
        (2, "crz 0,1 2/1", "z 0"),
        (2, "cu3 0,1 1/1,0/1,1/1", "cx 0,1"),
        (2, "cu 0,1 0/1,0/1,0/1,1/1", "z 0"),
        (2, "rxx 0,1 1/1", "x 0\nx 1"),
        (2, "rzz 0,1 1/1", "z 0\nz 1"),
        (3, "cswap 0,1,2\ncswap 0,1,2", ""),
        (3, "mcx 0,1,2\nmcx 0,1,2", ""),
        (2, "mcp 0,1 1/1", "cz 0,1"),
    ] {
        let report = equivalence(qubits, gate, qubits, same, "maxWork=100000000").unwrap();
        assert!(
            report.contains(r#""equal""#) || report.contains(r#""proportional""#),
            "{gate}: {report}"
        );
    }
}

#[test]
fn elements_are_checked_and_removed() {
    let mut g = WasmGraph::new(1);
    assert_eq!((g.dimension(), g.standard_site()), (1, None));
    assert_eq!(WasmGraph::new(0).standard_site(), Some(0));
    let site = g.add_site(vec![2.5]).unwrap();
    assert_eq!(code(g.add_site(vec![f64::NAN])), "NonFiniteCoordinate");
    assert_eq!(code(g.add_vertex("Y", site, None, None)), "InvalidArgument");
    let half = Some("1".to_string());
    assert_eq!(code(g.add_vertex("Z", site, half, None)), "InvalidArgument");
    assert_eq!(code(g.add_vertex("H", 9, None, None)), "UnknownSite");

    let (kinds, none) = (strings(&["Z", "H"]), strings(&["1", "2", "", ""]));
    let ids = g
        .add_vertices(kinds.clone(), vec![site, site], none.clone())
        .unwrap();
    assert_eq!(
        code(g.add_vertices(kinds, vec![site], none)),
        "InvalidArgument"
    );
    let plain = strings(&["plain"]);
    let [z, h] = [ids[0], ids[1]];
    let edges = g.add_edges(vec![z], vec![h], plain.clone()).unwrap();
    assert_eq!(code(g.add_edges(vec![z], vec![], plain)), "InvalidArgument");
    assert_eq!(code(g.add_edge(z, h, "wavy")), "InvalidArgument");
    assert_eq!(code(g.add_edge(z, 99, "plain")), "UnknownNode");

    g.set_layout(z, 1.5, -2.).unwrap();
    assert_has(
        &g.snapshot(),
        &[
            r#""sites":[{"id":"0","coordinates":[2.5]}]"#,
            r#"{"id":"0","type":"Z","site":"0","phase":["1","2"],"layout":[1.5,-2]}"#,
            r#"{"id":"1","type":"H","site":"0"}"#,
            r#""edges":[{"id":"0","source":"0","target":"1","type":"plain"}]"#,
        ],
    );
    g.clear_layout(z).unwrap();
    assert!(!g.snapshot().contains("layout"));

    // An H vertex needs two edges.
    assert!(g.validate().is_err());
    g.remove_edge(edges[0]).unwrap();
    assert_eq!(code(g.remove_edge(edges[0])), "UnknownEdge");
    let edge = g.add_edge(z, h, "hadamard").unwrap();
    g.remove_vertex(h).unwrap();
    assert_eq!(code(g.remove_edge(edge)), "UnknownEdge");
    assert_eq!(g.validate(), Ok(()));
}

#[test]
fn diagrams_are_combined_and_moved() {
    let (z, _) = wire(0, "Z");
    assert_eq!((z.input_count(), z.output_count()), (1, 1));
    let identity = format!(r#"{{"inputs":1,"outputs":1,"data":[{ONE},{ZERO},{ZERO},{ONE}]}}"#);
    assert_eq!(matrix(&z), identity);
    for kind in ["X", "identity"] {
        assert_eq!(matrix(&wire(0, kind).0), identity);
    }
    assert_eq!(matrix(&z.compose(&z).unwrap()), identity);
    assert_eq!(matrix(&z.adjoint().unwrap()), identity);
    assert_has(
        &matrix(&z.tensor(&z).unwrap()),
        &[r#""inputs":2,"outputs":2"#],
    );

    let mut scaled = z.duplicate();
    scaled.multiply_factor("2", "1", "1").unwrap(); // √2² · exp(iπ) = -2
    assert_has(&matrix(&scaled), &[r#"["-2","0","0","0","0"]"#]);
    assert_eq!(
        code(scaled.multiply_factor("x", "0", "1")),
        "InvalidArgument"
    );
    let approximate = z.evaluate_approximate(None, None, None).unwrap();
    assert_eq!(approximate, [1., 0., 0., 0., 0., 0., 1., 0.]);
    assert_eq!(
        code(z.evaluate(Some(0), Some(0), Some(0))),
        "EvaluationLimit:maxEdges"
    );

    let placed = z.embed_at(vec![1., 2.]).unwrap();
    assert_eq!(
        (placed.dimension(), placed.wire_cost().unwrap()),
        (2, vec![0., 0.])
    );
    assert_eq!(z.embed_at(vec![]).unwrap().dimension(), 0);
    assert_eq!(code(z.embed_at(vec![f64::INFINITY])), "NonFiniteCoordinate");
    assert_eq!(placed.isometric_embed(3).unwrap().dimension(), 3);
    assert_eq!(matrix(&placed.forget_geometry().unwrap()), identity);
}

/// Input at 0, an identity at 1 and an output at 2, joined by transports.
fn detour() -> WasmGraph {
    let mut g = WasmGraph::new(1);
    let sites = [0., 1., 2.].map(|x| g.add_site(vec![x]).unwrap());
    let i = g.add_vertex("boundary", sites[0], None, None).unwrap();
    let v = g.add_vertex("identity", sites[1], None, None).unwrap();
    let o = g.add_vertex("boundary", sites[2], None, None).unwrap();
    g.add_edge(i, v, "transport").unwrap();
    g.add_edge(v, o, "transport").unwrap();
    g.set_boundaries(vec![i], vec![o]).unwrap();
    g
}

#[test]
fn rewrites_report_every_relation_of_costs() {
    let run = |g: &mut WasmGraph, rule: RuleId| {
        let rules = strings(&[rule.as_str()]);
        g.simplify(rules, 9, Some(1_000_000), true, None, None, None)
            .unwrap()
    };
    let rule = |name: &str| {
        RuleId::ALL
            .into_iter()
            .find(|r| r.as_str() == name)
            .unwrap()
    };

    let direct = run(&mut detour(), rule("GEO_TRANSPORT_DIRECT"));
    assert_has(
        &direct,
        &[
            r#""relation":{"type":"triangleInequality","via":"1"}"#,
            r#""removedTerms":[["0","0","1"],["1","1","2"]]"#,
            r#""stop":"noMatch""#,
            r#""numericalTolerance":null"#,
        ],
    );
    let (mut unchanged, ids) = wire(0, "Z");
    let found = unchanged.find_matches("ZX_IDENTITY").unwrap();
    assert_eq!(found[0].vertices(), [ids[1]]);
    assert_eq!(found[0].edges(), [0, 1]);
    let report = unchanged
        .apply_match(&found[0], false, None, None, None)
        .unwrap();
    assert_has(
        &report,
        &[r#"{"type":"unchanged"}"#, r#""semantics":"notRequested""#],
    );
    assert_eq!(code(unchanged.find_matches("ZX_OTHER")), "InvalidArgument");

    // A transport within one site has the length 0.
    let mut g = WasmGraph::new(1);
    let here = g.add_site(vec![0.]).unwrap();
    let [a, b] = [(); 2].map(|()| spider(&mut g, "Z", here, "1", "4"));
    g.add_edge(a, b, "transport").unwrap();
    let zero = run(&mut g, rule("GEO_TRANSPORT_ID"));
    assert_has(&zero, &[r#"{"type":"zeroLengthRemoval"}"#]);

    // Moving the vertex to its two neighbors saves both transports of length 1.
    let mut g = WasmGraph::new(1);
    let [here, there] = [0., 1.].map(|x| g.add_site(vec![x]).unwrap());
    let moved = spider(&mut g, "Z", there, "1", "4");
    for _ in 0..2 {
        let v = spider(&mut g, "X", here, "1", "4");
        g.add_edge(moved, v, "transport").unwrap();
    }
    let report = run(&mut g, rule("GEO_RELOCATE"));
    assert_has(
        &report,
        &[
            r#""type":"intervalBound","beforeLower":1.99"#,
            r#""afterUpper":0}"#,
        ],
    );
    assert_eq!(g.wire_cost().unwrap()[0], 0.);

    let rules = strings(&["ZX_IDENTITY"]);
    let (mut g, _) = wire(0, "Z");
    let stopped = g
        .simplify(rules, 9, Some(0), true, None, None, None)
        .unwrap();
    assert_eq!(stopped, r#"{"stop":"workLimit","steps":[]}"#);
}

#[test]
fn costs_and_maps_are_compared() {
    let long = detour();
    let mut short = long.duplicate();
    let found = short.find_matches("GEO_TRANSPORT_DIRECT").unwrap();
    let step = short
        .apply_non_increasing(&found[0], vec![], None, None, None)
        .unwrap();
    assert_has(
        &step,
        &[
            r#"{"rewrite":{"rule":"GEO_TRANSPORT_DIRECT""#,
            r#""delta":0"#,
        ],
    );
    let rules = strings(&["GEO_TRANSPORT_DIRECT"]);
    let run = long
        .duplicate()
        .simplify_non_increasing(rules, 9, vec![], None, None, None);
    assert_has(&run.unwrap(), &[r#"{"stop":"noMatch","steps":[{"rewrite""#]);

    let same = long
        .compare(&short, vec![0.5, 0.], None, None, None)
        .unwrap();
    assert_has(
        &same,
        &[
            r#""semantics":{"relation":"equal"}"#,
            r#""before":{"value":2,"transportCount":2}"#,
            r#""after":{"value":2,"transportCount":1}"#,
            r#""tolerance":0.5,"ordering":"withinTolerance""#,
            r#""distance":0"#,
        ],
    );
    let unknown = long.compare(&short, vec![], Some(0), None, None).unwrap();
    assert_has(
        &unknown,
        &[r#""reason":"EvaluationLimit""#, r#""distance":null"#],
    );

    // The same ends with a Z spider of phase π in between.
    let mut other = long.duplicate();
    let z = spider(&mut other, "Z", 0, "1", "1");
    other.remove_edge(0).unwrap();
    other.add_edge(0, z, "plain").unwrap();
    other.add_edge(z, 1, "transport").unwrap();
    let different = long.compare(&other, vec![], None, None, None).unwrap();
    assert_has(
        &different,
        &[r#"{"relation":"different"}"#, r#""distance":"infinite""#],
    );
    assert_eq!(
        long.semantic_equal(&short, None, None, None).unwrap(),
        r#"{"relation":"equal"}"#
    );

    let (flat, ids) = wire(1, "identity");
    let mut away = flat.duplicate();
    let far = away.add_site(vec![1.]).unwrap();
    let v = away.add_vertex("identity", far, None, None).unwrap();
    away.remove_vertex(ids[1]).unwrap();
    away.add_edge(ids[0], v, "transport").unwrap();
    away.add_edge(v, ids[2], "transport").unwrap();
    let more = flat.compare_costs(&away, vec![]).unwrap();
    assert_has(
        &more,
        &[r#""delta":2"#, r#""ordering":"estimatedIncrease""#],
    );
    let less = away.compare_costs(&flat, vec![]).unwrap();
    assert_has(
        &less,
        &[r#""delta":-2"#, r#""ordering":"estimatedDecrease""#],
    );
}

#[test]
fn located_diagrams_keep_their_ends() {
    let g = detour();
    let limits = "exact=1 maxVertices=50 maxEdges=50 maxSteps=50";
    assert_eq!(code(g.normalize_at(9, limits)), "UnknownSite");
    let mut located = g.normalize_at(1, limits).unwrap();
    assert_eq!(located.semantics(), "exact");
    assert_eq!(located.logical().dimension(), 0);
    let before = matrix(&g);
    assert_eq!(matrix(&located.to_graph().unwrap()), before);
    assert_has(&located.reduce(9, EXACT).unwrap(), &[r#""stop":"noMatch""#]);
    let circuit = located
        .extract("exact=1 maxVertices=50 maxGates=50 maxWork=9999")
        .unwrap();
    assert_has(
        &circuit.describe(),
        &[r#"{"qubits":1,"gates":""#, r#""semantics":"exact""#],
    );
    assert_eq!(matrix(&circuit.to_graph().unwrap()), before);
}

#[test]
fn shared_labels_bound_cut_ranks() {
    let wire = |sizes, members, points, dimension, coordinates| {
        WasmLabels::new(vec![2], sizes, members, points, dimension, coordinates)
    };
    let plane = wire(vec![2], vec![0, 1], 2, 2, vec![0., 0., 3., 4.]).unwrap();
    assert_eq!(plane.cut_rank(vec![1, 0]), Ok(2));
    assert_eq!(plane.cut_rank(vec![1, 1]), Ok(1));
    assert_eq!(plane.weighted_length(), Ok(5.));
    // Y = [[1, 0], [0, 1]], Z = Y - G and G = [[0, 4], [0, 0]]: q = 2 and b = 0.
    let identity = "1,0,0,0,0;0,0,0,0,0;0,0,0,0,0;1,0,0,0,0;";
    let main = "1,0,0,0,0;-4,0,0,0,0;0,0,0,0,0;1,0,0,0,0;";
    let divisible = "0,0,0,0,0;4,0,0,0,0;0,0,0,0,0;0,0,0,0,0;";
    assert_eq!(
        plane
            .two_error_bound(main, divisible, "maxEntries=4")
            .unwrap(),
        r#"{"denominatorBits":0,"errorRatioSquared":0,"retainedRankRatio":1,"divisibilityBits":2,"functionalLowerBound":5}"#
    );
    let zero = "0,0,0,0,0;0,0,0,0,0;0,0,0,0,0;0,0,0,0,0;";
    let space = wire(vec![2], vec![0, 1], 2, 3, vec![0., 0., 0., 1., 0., 0.]).unwrap();
    assert_eq!(
        space.two_error_bound(identity, zero, "").unwrap(),
        r#"{"denominatorBits":0,"errorRatioSquared":0,"retainedRankRatio":1}"#
    );
    let bound = |main: &str, options: &str| code(plane.two_error_bound(main, zero, options));
    assert_eq!(
        bound(identity, "maxEntries=3"),
        "EvaluationLimit:maxEntries"
    );
    assert_eq!(bound(identity, "other=3"), "InvalidArgument");
    assert_eq!(bound("1,0,0,0,0;", ""), "ShapeMismatch");
    assert_eq!(bound("1,0,0,0;", ""), "InvalidArgument");
    assert_eq!(bound("1,0,0,0,-1;", ""), "InvalidArgument");
    assert_eq!(bound("x,0,0,0,0;", ""), "InvalidArgument");

    let point = wire(vec![2], vec![0, 1], 2, 0, vec![]).unwrap();
    assert_eq!(point.weighted_length(), Ok(0.));
    let refused = [
        wire(vec![2], vec![0], 1, 1, vec![0.]),
        wire(vec![1], vec![1], 1, 1, vec![0.]),
        wire(vec![1], vec![0], 1, 1, vec![]),
    ];
    for labels in refused {
        assert_eq!(code(labels), "InvalidArgument");
    }
    assert_eq!(code(wire(vec![0], vec![], 1, 1, vec![0.])), "ShapeMismatch");
    assert_eq!(
        code(wire(vec![1], vec![0], 1, 1, vec![f64::NAN])),
        "NonFiniteCoordinate"
    );
    let size = 1 << 31;
    let large = WasmLabels::new(
        vec![size; 2],
        vec![2; 2],
        vec![0, 1, 0, 1],
        2,
        1,
        vec![0., 1.],
    )
    .unwrap();
    assert_eq!(code(large.cut_rank(vec![1, 0])), "EvaluationLimit");
    let huge = WasmLabels::new(
        vec![size; 3],
        vec![2; 3],
        vec![0, 1, 0, 1, 0, 1],
        2,
        1,
        vec![0., 1.],
    );
    assert_eq!(code(huge.unwrap().cut_rank(vec![1, 0])), "EvaluationLimit");
    let far = wire(vec![2], vec![0, 1], 2, 1, vec![-f64::MAX, f64::MAX]).unwrap();
    assert_eq!(code(far.weighted_length()), "GeometryOverflow");
    assert_eq!(
        code(far.two_error_bound(identity, zero, "")),
        "GeometryOverflow"
    );
}

#[test]
fn placed_states_are_estimated() {
    // The cut between two joined qubits has the rank 2 between the positions 0 and 3.
    let pair = |dimension: u32, coordinates: Vec<f64>| {
        WasmPlacedState::new("graph", 2, 2, vec![0, 1, 1, 0], dimension, coordinates, "").unwrap()
    };
    let line = pair(1, vec![0., 3.]);
    assert_eq!(
        line.estimate(None, "").unwrap(),
        r#"{"value":3,"method":"line"}"#
    );
    assert_eq!(
        line.projection_integral(vec![1.], "maxDirections=5"),
        Ok(3.)
    );
    let point = pair(0, vec![]).estimate(None, "").unwrap();
    assert_eq!(point, r#"{"value":0,"method":"zeroDimensional"}"#);
    let plane = pair(2, vec![0., 0., 3., 0.])
        .estimate(None, "planarDirections=8")
        .unwrap();
    assert_has(&plane, &[r#""method":"planarMidpoint","directions":"#]);
    let space = pair(3, vec![0., 0., 0., 3., 0., 0.]);
    let space = space.estimate(Some(7), "gaussianSamples=16").unwrap();
    assert_has(
        &space,
        &[r#""method":"gaussianMonteCarlo","seed":"7","samples":16"#],
    );
    let bell = WasmPlacedState::new("css", 1, 2, vec![1, 1], 1, vec![0., 3.], "").unwrap();
    assert_eq!(bell.log2_cut_rank(vec![0, 1], ""), Ok(1));

    let mut g = WasmGraph::new(0);
    let z = spider(&mut g, "Z", 0, "0", "1");
    let ends = [(); 2].map(|()| g.add_vertex("boundary", 0, None, None).unwrap());
    for end in ends {
        g.add_edge(z, end, "plain").unwrap();
    }
    g.set_boundaries(vec![], ends.to_vec()).unwrap();
    let state = g.placed_state("").unwrap();
    assert_eq!(
        (state.factors(), state.log2_cut_rank(vec![0, 1], "")),
        (2, Ok(1))
    );
}

#[test]
fn graph_like_steps_are_reported() {
    let vertices = |g: &WasmGraph, phase: &str| -> Vec<u64> {
        let json = g.snapshot();
        let items = json.split(r#"{"id":""#);
        let found = items.filter(|item| item.contains(phase));
        found
            .map(|item| item.split('"').next().unwrap().parse().unwrap())
            .collect()
    };
    let internal = |phase: (&str, &str), count: usize| {
        let mut g = WasmGraph::new(0);
        let ids: Vec<_> = (0..count)
            .map(|_| spider(&mut g, "Z", 0, phase.0, phase.1))
            .collect();
        for pair in ids.windows(2) {
            g.add_edge(pair[0], pair[1], "hadamard").unwrap();
        }
        (g, ids)
    };
    // A spider with phase π/2 and no legs is 1 + i, and two joined ones with phase 0 are √2.
    let (mut g, ids) = internal(("1", "2"), 1);
    assert_eq!(vertices(&g, r#""phase":["1","2"]"#), ids);
    let step = g.local_complement(ids[0], EXACT).unwrap();
    assert_has(
        &step,
        &[r#""removedVertices":["0"]"#, r#""semantics":"exact""#],
    );
    assert_has(&matrix(&g), &[r#"["1","0","1","0","0"]"#]);
    let (mut g, ids) = internal(("0", "1"), 2);
    let step = g.pivot(ids[0], ids[1], EXACT).unwrap();
    assert_has(&step, &[r#""removedVertices":["0","1"]"#]);
    assert_has(&matrix(&g), &[r#"["0","1","0","-1","0"]"#]);
    assert_eq!(code(g.pivot(0, 1, EXACT)), "UnknownNode");

    // Two phase gadgets π/4 on the same two vertices are one with the phase π/2.
    let mut g = graph_like(2, "h 0\nh 1");
    let map = matrix(&g);
    let (mut fused, spiders) = (g.duplicate(), vertices(&g, r#""type":"Z""#));
    let mut leaves = Vec::new();
    for _ in 0..2 {
        let [leaf, hub] = [
            spider(&mut fused, "Z", 0, "1", "4"),
            spider(&mut fused, "Z", 0, "0", "1"),
        ];
        leaves.push(leaf);
        fused.add_edge(leaf, hub, "hadamard").unwrap();
        for &v in &spiders[..2] {
            fused.add_edge(hub, v, "hadamard").unwrap();
        }
    }
    let before = matrix(&fused);
    let limits = "exact=1 maxVertices=99 maxEdges=99 maxSteps=9 maxWork=99999";
    let report = fused.fuse_phase_gadgets(limits).unwrap();
    assert_has(&report, &[&format!(r#""leaf":["{}"]"#, leaves[0])]);
    assert_has(
        &report,
        &[r#""phasesBefore":[["1","4"],["1","4"]],"phaseAfter":["1","2"]"#],
    );
    assert_eq!(matrix(&fused), before);
    let report = g.reduce(9, EXACT).unwrap();
    assert_has(&report, &[r#"{"stop":"noMatch""#]);
    assert_eq!(matrix(&g), map);
}

#[test]
fn flows_and_patterns_are_described() {
    let g = graph_like(1, "h 0\nt 0\nh 0");
    let flow = g.find_gflow("maxVertices=99 maxWork=99999").unwrap();
    assert_has(&flow, &[r#"{"layers":["#, r#""corrections":[["#]);
    let labels = g.xy_measurements("").unwrap();
    let pairs = labels.trim_matches(['[', ']']).split("],[");
    let pairs = pairs.map(|pair| pair.trim_matches('"').split_once(r#"",""#).unwrap());
    let (ids, names): (Vec<u64>, Vec<String>) = pairs
        .map(|(id, name)| (id.parse::<u64>().unwrap(), name.to_string()))
        .unzip();
    let found = g.find_pauli_flow(ids.clone(), names.clone(), "").unwrap();
    assert_has(&found, &[r#""layers":"#]);
    let certificate = |text: &str| {
        // The same certificate in the format of the boundary.
        let (layers, corrections) = text.split_once(r#"],"corrections":["#).unwrap();
        let mut lines = String::new();
        let layers = layers
            .trim_start_matches(r#"{"layers":["#)
            .trim_matches(['[', ']']);
        for layer in layers.split("],[") {
            lines += &format!("layer {}\n", layer.replace('"', ""));
        }
        for item in corrections.trim_end_matches("]}").split("]],[") {
            let item = item.trim_matches(['[', ']']).replace('"', "");
            let (vertex, set) = item.split_once(",[").unwrap();
            lines += &format!("correct {vertex} {set}\n");
        }
        let result = g.validate_pauli_flow(ids.clone(), names.clone(), &lines, "");
        assert_eq!(result, Ok(()), "{lines}");
        lines
    };
    certificate(&found);
    let lines = certificate(&flow);
    assert_eq!(g.validate_gflow(&lines, ""), Ok(()), "{lines}");
    let twice = format!("{lines}{}", lines.lines().last().unwrap());
    assert_eq!(code(g.validate_gflow(&twice, "")), "InvalidArgument");
    let id = ids[0];
    let twice = format!("correct {id} {id},{id}");
    assert_eq!(code(g.validate_gflow(&twice, "")), "InvalidArgument");
    let unknown = g.find_pauli_flow(vec![id], strings(&["ZX"]), "");
    assert_eq!(code(unknown), "InvalidArgument");

    // A closed vertex with phase π/4 cannot be corrected.
    let mut closed = WasmGraph::new(0);
    let v = spider(&mut closed, "Z", 0, "1", "4");
    let blocked = format!(r#"{{"blocked":["{v}"]}}"#);
    assert_eq!(closed.find_gflow("").unwrap(), blocked);
    assert_eq!(
        closed
            .find_pauli_flow(vec![v], strings(&["XY"]), "")
            .unwrap(),
        blocked
    );

    let limits = "exact=1 maxVertices=99 maxFlowWork=99999 maxOperations=999 maxWork=99999";
    let g = graph_like(2, "h 0\nt 0\ncz 0,1\nh 0\nh 1\nt 1\nh 1\nswap 0,1\ns 0");
    let pattern = g.extract_pattern(limits).unwrap();
    let text = pattern.describe();
    assert_has(
        &text,
        &[
            r#"{"type":"prepare","qubit":"#,
            r#"{"type":"cz","qubits":["#,
            r#"{"type":"measure","measurement":0}"#,
            r#""axis":""#,
            r#""semantics":"exact""#,
        ],
    );
    let count = text.matches(r#""phaseCorrection""#).count();
    let corrected = pattern.branch(vec![1; count], true, Some(999)).unwrap();
    assert_eq!(matrix(&corrected), matrix(&g));
    assert!(pattern.branch(vec![0; count], false, None).is_ok());
    assert_eq!(
        code(pattern.branch(vec![0; count], true, Some(1))),
        "ConstructionLimit:maxVertices"
    );
}

#[test]
fn webs_and_errors_are_described() {
    // Z on the input of a wire is Z on its output, and the same holds for X.
    let (g, _) = wire(0, "identity");
    let webs = g.pauli_webs("maxWork=9999").unwrap();
    for axis in ["X", "Z"] {
        assert_has(&webs, &[&format!(r#"["0",["{axis}","{axis}"]]"#)]);
    }
    assert_has(&webs, &[r#""regions":[]"#]);
    for (letters, name) in [("I", "I"), ("X", "X"), ("Y", "Y"), ("Z", "Z")] {
        let moved = g.propagate_paulis(&[0], &[1], letters, "").unwrap();
        assert_has(&moved, &[r#"{"syndrome":[]"#, &format!(r#"["{name}"]"#)]);
    }
    assert_eq!(
        code(g.propagate_paulis(&[0], &[], "X", "")),
        "InvalidArgument"
    );
    assert_eq!(
        code(g.propagate_paulis(&[0], &[0], "A", "")),
        "InvalidArgument"
    );
    assert_eq!(code(g.propagate_paulis(&[7], &[0], "X", "")), "UnknownEdge");

    // Two joined Z spiders with phase 0 are the number 2, or 0 with a Z between them. X changes nothing.
    let mut closed = WasmGraph::new(0);
    let [a, b] = [(); 2].map(|()| spider(&mut closed, "Z", 0, "0", "1"));
    let edge = closed.add_edge(a, b, "plain").unwrap();
    assert_has(
        &closed.pauli_webs("").unwrap(),
        &[r#""regions":[{"edges":[["0",["X","X"]]]"#],
    );
    let detected = closed.propagate_paulis(&[edge], &[0], "Z", "").unwrap();
    assert_eq!(detected, r#"{"syndrome":[0],"boundary":null}"#);
    let allowed = closed.propagate_paulis(&[edge], &[0], "X", "").unwrap();
    assert_eq!(
        allowed,
        r#"{"syndrome":[],"boundary":{"outputs":[],"inputs":[],"phase":0}}"#
    );
}

#[test]
fn diagrams_are_simplified_as_a_whole() {
    let g = diagram(2, "cx 0,1\nt 1\ncx 0,1\ncx 0,1\nt 1\ncx 0,1\nh 0");
    for level in ["interior", "clifford", "full", "thirdOrder"] {
        let limits = "exact=1 maxSteps=99 maxWork=99999";
        let mut result = g.simplify_level(level, limits).unwrap();
        assert_has(
            &result.report(),
            &[r#"{"rules":[["#, r#""nonCliffordBefore":2"#],
        );
        let graph = result.take_graph().unwrap();
        assert_eq!(matrix(&graph), matrix(&g));
        assert!(result.take_graph().is_none());
    }
    assert_eq!(code(g.simplify_level("most", EXACT)), "InvalidArgument");
    let like = graph_like(1, "h 0\nt 0");
    assert_has(
        &like.extract_circuit(EXACT).unwrap(),
        &[r#"{"qubits":1,"gates":""#],
    );
    for (options, semantics) in [(EXACT, "exact"), ("exact=0 maxWork=99999", "notRequested")] {
        let program = g.extract_program(options).unwrap();
        assert_has(
            &program,
            &[r#"{"qubits":2"#, &format!(r#""semantics":"{semantics}""#)],
        );
    }
    let mut closed = WasmGraph::new(0);
    spider(&mut closed, "Z", 0, "0", "1");
    let two = r#"{"value":["2","0","0","0","0"],"terms":1}"#;
    assert_eq!(closed.closed_value("maxTerms=9 maxWork=9999").unwrap(), two);
}

#[test]
fn circuits_are_optimized() {
    let limits = "maxQubits=9 maxGates=99 maxWork=99999";
    let checked = format!("{limits} exact=1");
    let twice = "t 0\ncx 0,1\nt 0";
    for policy in ["nonIncreasingCnot", "tCountThenCnot", "always"] {
        let report = optimize_phases(2, twice, policy, &checked).unwrap();
        assert_has(
            &report,
            &[r#""mergedPhases":1"#, r#""tCountBefore":2,"tCountAfter":0"#],
        );
    }
    assert_eq!(
        code(optimize_phases(2, twice, "never", EXACT)),
        "InvalidArgument"
    );
    let merged = teleport(2, twice, &checked).unwrap();
    assert_has(&merged, &[r#""nonCliffordBefore":2,"nonCliffordAfter":0"#]);
    let shorter = local(2, "h 0\nh 0\ncx 0,1", "").unwrap();
    assert_has(
        &shorter,
        &[r#""gates":"cx 0,1\u000a""#, r#""cnots":1,"depth":1}}"#],
    );
    assert_has(
        &reduce_t(2, twice, &checked).unwrap(),
        &[r#""nonCliffordAfter":0"#],
    );
    let rebuilt = synthesize(2, twice, "window=4 maxWork=99999").unwrap();
    assert_has(&rebuilt, &[r#""rotations":2"#, r#""complete":true"#]);
    let basic = basic_gates(3, "mcx 0,1,2", "").unwrap();
    assert_has(&basic, &[r#""tCount":7"#]);
    assert!(basic_gates(4, "mcx 0,1,2,3", "ancillas=1").is_ok());
    assert_has(
        &basic_gates(1, "p 0 1/3", "").unwrap(),
        &[r#""tCount":null"#],
    );

    let route = |couplings: &[u32], directed| {
        route_circuit(3, "cx 0,2", couplings.to_vec(), directed, &checked)
    };
    // Each of the two swaps is three CNOTs.
    let swapped = route(&[0, 1, 1, 2], false).unwrap();
    assert_has(
        &swapped,
        &[r#""swaps":2"#, r#""cnotCountBefore":1,"cnotCountAfter":7"#],
    );
    assert_has(
        &route(&[1, 0, 2, 1], true).unwrap(),
        &[r#""directionReversals":"#],
    );
    assert_eq!(code(route(&[0], false)), "InvalidArgument");
}

#[test]
fn circuits_are_compared_and_evaluated() {
    let relation = |a: &str, b: &str, options: &str| equivalence(1, a, 1, b, options).unwrap();
    assert_eq!(relation("h 0\nh 0", "", ""), r#"{"type":"equal"}"#);
    assert_eq!(relation("x 0", "", ""), r#"{"type":"different"}"#);
    // rz(2π) = -1
    let sign = relation("rz 0 2/1", "", "");
    assert_has(&sign, &[r#"{"type":"proportional""#]);
    // The simplification leaves the phase π/4, which alone does not show that the maps differ.
    assert_eq!(relation("", "t 0", ""), r#"{"type":"undecided"}"#);
    let value = circuit_amplitude(1, "x 0", "0", "1", "maxTerms=9").unwrap();
    assert_has(&value, &[&format!(r#"{{"value":{ONE}"#)]);
    assert_eq!(
        code(circuit_amplitude(1, "", "2", "0", "")),
        "InvalidArgument"
    );
}

#[test]
fn missing_values_are_internal_errors() {
    assert_eq!(expected(Some(1), "a value"), Ok(1));
    assert_eq!(
        expected::<u8>(None, "a value"),
        Err("Internal|a value is missing".into())
    );
}

#[test]
fn qubits_start_and_end_within_a_circuit() {
    // Qubit 1 starts and ends in the state 0. The diagram leaves out 1/√2 for each end.
    let mut result = circuit_graph(2, vec![0], "init 1\nx 0\nterm 1", 100).unwrap();
    assert_eq!(result.sqrt2_power(), "-2");
    let two = r#"["2","0","0","0","0"]"#;
    let x = format!(r#"{{"inputs":1,"outputs":1,"data":[{ZERO},{two},{two},{ZERO}]}}"#);
    assert_eq!(matrix(&result.take_graph().unwrap()), x);
    for (inputs, gates) in [
        (vec![5], ""),
        (vec![0], "init 7"),
        (vec![0], "h 1"),
        (vec![0], "term 0\nh 0"),
        (vec![0], "h x"),
        (vec![0], "rz 0 1"),
    ] {
        assert_eq!(
            code(circuit_graph(2, inputs, gates, 100)),
            "InvalidArgument",
            "{gates}"
        );
    }
    // Larger than the memory that is reserved at first.
    let mut long = circuit_graph(1, vec![0], &"t 0\nh 0\n".repeat(3000), 100_000).unwrap();
    let long = long.take_graph().unwrap();
    assert!(long.snapshot().matches(r#""type":"Z""#).count() >= 3000);
}

#[test]
fn snapshots_name_every_type() {
    let mut g = detour();
    spider(&mut g, "X", 0, "1", "1");
    let names = [
        r#""type":"X""#,
        r#""type":"identity""#,
        r#""type":"transport""#,
    ];
    assert_has(&g.snapshot(), &names);
}

#[test]
fn reports_tell_before_from_after() {
    let simplify = |g: &mut WasmGraph, rule: &str| {
        g.simplify(strings(&[rule]), 9, None, false, None, None, None)
            .unwrap()
    };
    // The two transports 0-1 and 1-2 become one from 0 to 2.
    let report = simplify(&mut detour(), "GEO_TRANSPORT_DIRECT");
    assert_has(
        &report,
        &[r#""removedTerms":[["0","0","1"],["1","1","2"]]"#],
    );
    assert_has(&report, &[r#""addedTerms":[["2","0","2"]]"#]);

    // A closed wire is the trace of the identity, which is 2.
    let mut closed = WasmGraph::new(0);
    let z = spider(&mut closed, "Z", 0, "0", "1");
    closed.add_edge(z, z, "plain").unwrap();
    closed.multiply_factor("300", "0", "1").unwrap();
    let report = simplify(&mut closed, "ZX_IDENTITY");
    let two = r#"["2","0","0","0","0"]"#;
    assert_has(
        &report,
        &[&format!(r#""scalarBefore":{ONE},"scalarAfter":{two}"#)],
    );
    let factor = r#"["300","0","1"]"#;
    assert_has(
        &report,
        &[&format!(
            r#""factorBefore":{factor},"factorAfter":{factor}"#
        )],
    );

    // A spider with the phase π/2 and no legs is 1 + i.
    let mut g = WasmGraph::new(0);
    let v = spider(&mut g, "Z", 0, "1", "2");
    let step = g.local_complement(v, EXACT).unwrap();
    let sum = r#"["1","0","1","0","0"]"#;
    assert_has(
        &step,
        &[&format!(r#""scalarBefore":{ONE},"scalarAfter":{sum}"#)],
    );

    let limits = "exact=1 maxWork=99999";
    let always = optimize_phases(2, "cx 0,1\nt 1", "always", limits).unwrap();
    assert_has(&always, &[r#""cnotCountBefore":1,"cnotCountAfter":3"#]);
    // CNOT(0, 1) is CNOT(1, 0) between two Hadamard gates on each qubit.
    let turned = route_circuit(2, "cx 0,1", vec![1, 0], true, limits).unwrap();
    assert_has(
        &turned,
        &[r#""swaps":0,"directionReversals":1,"addedHadamards":4"#],
    );
    // rz(π/3) = exp(-iπ/6) · diag(1, exp(iπ/3))
    let kept = local(1, "rz 0 1/3\nx 0\nx 0", "").unwrap();
    assert_has(
        &kept,
        &[r#""gates":"p 0 1/3\u000a","factor":["0","11","6"]"#],
    );
    assert_has(&kept, &[r#""before":{"gates":3,"cnots":0,"depth":3}"#]);
    assert_has(&kept, &[r#""after":{"gates":1,"cnots":0,"depth":1}"#]);
    // One T gate cannot be lowered.
    let minimal = reduce_t(1, "t 0", limits).unwrap();
    assert_has(&minimal, &[r#""blocks":1,"replacedBlocks":0"#]);
}

#[test]
fn diagrams_are_compared_by_their_traces() {
    let (identity, _) = wire(0, "Z");
    let compare = |second: &WasmGraph, options: &str| identity.graph_equivalence(second, options);
    assert_eq!(compare(&identity, "").unwrap(), r#"{"type":"equal"}"#);
    // The number 1 + exp(i pi/4) is not a root of unity times a power of sqrt(2), and its square
    // of the absolute value is sqrt(2) (1 + sqrt(2)), where 1 + sqrt(2) has the norm -1.
    let with = |numerator: &str, denominator: &str| {
        let (mut graph, _) = wire(0, "Z");
        graph
            .add_vertex("Z", 0, Some(numerator.into()), Some(denominator.into()))
            .unwrap();
        graph
    };
    let text = compare(&with("1", "4"), "").unwrap();
    assert!(
        text.starts_with(r#"{"type":"proportional","numerator":["#),
        "{text}"
    );
    assert!(text.contains(r#""denominator":"1","factor":["#), "{text}");
    assert_eq!(
        compare(&with("1", "1"), "").unwrap(),
        r#"{"type":"different"}"#
    );
    assert_eq!(
        compare(&with("1", "3"), "").unwrap(),
        r#"{"type":"undecided"}"#
    );
    assert_eq!(
        code(compare(&identity, "maxWork=0")),
        "GraphLikeLimit:maxWork"
    );
    assert_eq!(code(compare(&identity, "maxGates=1")), "InvalidArgument");
    assert_eq!(
        code(compare(&WasmGraph::new(0), "")),
        "BoundaryTypeMismatch"
    );
}

#[test]
fn errors_name_the_option_to_raise() {
    let text = |limit| crate::encode(geozx::Error::SpectrumLimit(limit));
    assert_eq!(
        text(Some("max_cut_evaluations")),
        "SpectrumLimit:maxCutEvaluations|maxCutEvaluations is exceeded"
    );
    assert_eq!(text(None), "SpectrumLimit|SpectrumLimit");
}

#[test]
fn every_limit_reaches_its_own_setting() {
    // Two edges and a matrix of four entries.
    let (g, _) = wire(0, "Z");
    assert!(g.evaluate(Some(2), Some(4), None).is_ok());
    assert_eq!(
        code(g.evaluate(None, Some(3), None)),
        "EvaluationLimit:maxEntries"
    );
    assert_eq!(
        code(g.evaluate(Some(1), None, None)),
        "EvaluationLimit:maxEdges"
    );

    let gates = "h 0\n".to_string() + &"t 0\nh 0\n".repeat(6);
    let amplitude = |options: &str| circuit_amplitude(1, &gates, "0", "0", options);
    assert!(amplitude("maxTerms=1000 maxWork=9999999").is_ok());
    assert!(amplitude("maxTerms=1 maxWork=9999999").is_err());
    let narrow = synthesize(1, &gates, "window=1").unwrap();
    assert_has(&narrow, &[r#""complete":true"#]);

    let g = graph_like(1, "h 0\nt 0\nh 0");
    assert!(g.extract_pattern("exact=1 maxWork=99999").is_ok());
    let limited = |options: &str| code(g.extract_pattern(options));
    assert_eq!(
        limited("exact=0 maxFlowWork=0"),
        "PauliFlowLimit:maxFlowWork"
    );
    assert_eq!(limited("exact=0 maxWork=0"), "ExtractionLimit:maxWork");
    assert!(
        g.extract_pattern("exact=1 maxFlowWork=1 maxWork=99999")
            .is_err()
    );

    let positions = vec![0., 0., 0., 3., 0., 0.];
    let state = WasmPlacedState::new("graph", 2, 2, vec![0, 1, 1, 0], 3, positions, "").unwrap();
    assert!(
        state
            .estimate(None, "gaussianSamples=16 maxCutEvaluations=99")
            .is_ok()
    );
    assert!(
        state
            .estimate(None, "gaussianSamples=16 maxCutEvaluations=1")
            .is_err()
    );
}

#[test]
fn branches_of_patterns_depend_on_the_outcomes() {
    let g = graph_like(1, "h 0\nt 0\nh 0");
    let pattern = g.extract_pattern("exact=1").unwrap();
    let text = pattern.describe();
    // The first and the last qubit are the vertices next to the input 0 and the output 1.
    let snapshot = g.snapshot();
    let next_to = |end: &str| {
        let is_end = |item: &&str| item.contains(&format!(r#"":"{end}""#));
        let edge = snapshot
            .split(r#"{"id":"#)
            .filter(|item| item.contains("source"));
        let edge = edge
            .map(|item| item.split_once(',').unwrap().1)
            .find(is_end)
            .unwrap();
        let ids = edge.split('"').filter(|part| part.parse::<u64>().is_ok());
        ids.into_iter().find(|&id| id != end).unwrap()
    };
    let [first, last] = ["0", "1"].map(next_to);
    assert_has(
        &text,
        &[&format!(r#"{{"inputs":["{first}"],"outputs":["{last}"]"#)],
    );
    // A phase π/4 is measured at the angle -π/4.
    assert_has(
        &text,
        &[r#""angle":["7","4"]"#, r#""phaseCorrection":["0","1"]}]"#],
    );
    let count = text.matches(r#""phaseCorrection""#).count();
    let branch = |outcome: u8, corrected| {
        let graph = pattern
            .branch(vec![outcome; count], corrected, None)
            .unwrap();
        matrix(&graph)
    };
    let map = matrix(&g);
    assert_eq!(
        [branch(0, true), branch(1, true)],
        [map.clone(), map.clone()]
    );
    assert_eq!(branch(0, false), map);
    assert_ne!(branch(1, false), map);
}
