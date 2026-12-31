// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

//! Builds random diagrams from a fixed seed and prints the results of geozx as JSON.
//! The TypeScript tests repeat the same operations through WASM and compare the results.

use geozx::rewrite::{CostRelation, RuleId, StopReason, Verification, simplify};
use geozx::{
    EdgeId, EdgeKind, Error, EuclideanSpace, EvaluationLimits, Graph, NodeId, NodeKind, Point,
    RationalPhase, evaluate, wire_cost,
};
use geozx_wasm::{edge_kind_name, json_scalar, node_kind_name};

struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

fn list(items: impl Iterator<Item = String>) -> String {
    format!("[{}]", items.collect::<Vec<_>>().join(","))
}

fn node_ids(ids: &[NodeId]) -> String {
    list(ids.iter().map(|id| format!("\"{}\"", id.index())))
}

fn edge_ids(ids: &[EdgeId]) -> String {
    list(ids.iter().map(|id| format!("\"{}\"", id.index())))
}

fn matrix(graph: &Graph) -> String {
    match evaluate(graph, EvaluationLimits::default()) {
        Ok(m) => format!(
            r#"{{"data":{}}}"#,
            list(m.data().iter().copied().map(json_scalar))
        ),
        Err(e) => format!(r#"{{"error":"{}"}}"#, e.code()),
    }
}

/// Simplifies a copy with all rules and describes the trace and the resulting diagram.
fn simplified(graph: &Graph, max_steps: usize) -> Result<String, Error> {
    let mut graph = graph.clone();
    let report = match simplify(&mut graph, &RuleId::ALL, max_steps, Verification::default()) {
        Ok(report) => report,
        Err(e) => return Ok(format!(r#"{{"error":"{}"}}"#, e.code())),
    };
    let steps = list(report.steps.iter().map(|step| {
        let relation = match &step.cost.relation {
            CostRelation::UnchangedTerms => "unchanged".to_string(),
            CostRelation::ZeroLengthRemoval => "zeroLengthRemoval".to_string(),
            CostRelation::TriangleInequality { via } => format!("via {}", via.index()),
            CostRelation::IntervalBound {
                before_lower_bits,
                after_upper_bits,
            } => {
                let [before, after] =
                    [before_lower_bits, after_upper_bits].map(|&b| f64::from_bits(b));
                format!("{before} to {after}")
            }
            other => {
                panic!("not in the TypeScript types: {other:?}")
            }
        };
        format!(
            r#"["{}",{},{},{},{},{},{},"{relation}"]"#,
            step.rule.as_str(),
            node_ids(&step.involved_nodes),
            edge_ids(&step.involved_edges),
            node_ids(&step.removed_nodes),
            edge_ids(&step.removed_edges),
            edge_ids(&step.added_edges),
            json_scalar(step.scalar_after),
        )
    }));
    let stop = match report.stop {
        StopReason::NoMatch => "noMatch",
        StopReason::StepLimit => "stepLimit",
        other => panic!("not in the TypeScript types: {other:?}"),
    };
    let nodes: Vec<_> = graph.nodes().map(|(id, _)| id).collect();
    let edges: Vec<_> = graph.edges().map(|(id, _)| id).collect();
    Ok(format!(
        r#"{{"stop":"{stop}","steps":{steps},"vertices":{},"edges":{},"cost":{:?}}}"#,
        node_ids(&nodes),
        edge_ids(&edges),
        wire_cost(&graph)?.value,
    ))
}

fn case(rng: &mut Rng) -> Result<String, Error> {
    let dimension = [0, 0, 2][rng.below(3)];
    let mut graph = Graph::new(EuclideanSpace::new(dimension));
    let mut points = Vec::new();
    if dimension > 0 {
        for i in 0..2 {
            let point = vec![i as f64, -0.5];
            points.push(format!("{point:?}"));
            graph.space_mut().add_site(Point::new(point)?)?;
        }
    }
    let sites: Vec<_> = graph.space().sites().map(|(id, _)| id).collect();

    let (mut nodes, mut vertices, mut edges) = (Vec::new(), Vec::new(), Vec::new());
    let (mut inputs, mut outputs) = (Vec::new(), Vec::new());
    let mut add = |graph: &mut Graph, kind: NodeKind, site, phase: Option<(i128, i128)>| {
        let rational = phase.map(|(n, d)| RationalPhase::new(n, d)).transpose()?;
        let id = graph.add_node(kind, site, rational)?;
        let phase = phase.map_or("null".into(), |(n, d)| format!(r#"["{n}","{d}"]"#));
        vertices.push(format!(
            r#"{{"type":"{}","site":"{}","phase":{phase}}}"#,
            node_kind_name(kind),
            site.index()
        ));
        Ok::<_, Error>(id)
    };
    // Half of the cases are a chain from an input to an output, to which most rules apply.
    let chain = rng.below(2) == 0;
    if chain {
        let site = sites[rng.below(sites.len())];
        nodes.push((add(&mut graph, NodeKind::Boundary, site, None)?, site));
        inputs.push(nodes[0].0);
    }
    for _ in 0..if chain { 2 + rng.below(6) } else { 0 } {
        let kinds = [
            (NodeKind::ZSpider, Some((0, 1))),
            (NodeKind::ZSpider, Some((rng.below(8) as i128, 4))),
            (NodeKind::XSpider, Some((rng.below(8) as i128, 4))),
            (NodeKind::Hadamard, None),
            (NodeKind::Hadamard, None),
            (NodeKind::Identity, None),
            (NodeKind::Identity, None),
        ];
        let (kind, phase) = kinds[rng.below(kinds.len())];
        let site = sites[rng.below(sites.len())];
        nodes.push((add(&mut graph, kind, site, phase)?, site));
    }
    if chain {
        let site = sites[rng.below(sites.len())];
        nodes.push((add(&mut graph, NodeKind::Boundary, site, None)?, site));
        outputs.push(nodes[nodes.len() - 1].0);
    }
    // Some others are four spiders in a ring, or in two pairs with double edges.
    let ring = !chain && rng.below(3) == 0;
    if ring {
        let site = sites[rng.below(sites.len())];
        for i in 0..4 {
            let kind = [NodeKind::ZSpider, NodeKind::XSpider][i % 2];
            nodes.push((add(&mut graph, kind, site, Some((0, 1)))?, site));
        }
    }
    for _ in 0..if chain || ring { 0 } else { 1 + rng.below(3) } {
        let kind = [NodeKind::ZSpider, NodeKind::XSpider][rng.below(2)];
        // A few phases outside Clifford+T check that errors agree too.
        let denominator = if rng.below(12) == 0 { 3 } else { 4 };
        let phase = (rng.below(16) as i128 - 8, denominator);
        let site = sites[rng.below(sites.len())];
        nodes.push((add(&mut graph, kind, site, Some(phase))?, site));
    }
    let mut connect = |graph: &mut Graph, a, b, kind| {
        graph.add_edge(a, b, kind)?;
        edges.push(format!(
            r#"["{}","{}","{}"]"#,
            a.index(),
            b.index(),
            edge_kind_name(kind)
        ));
        Ok::<_, Error>(())
    };
    if chain {
        for pair in nodes.windows(2) {
            let kind = if pair[0].1 != pair[1].1 || rng.below(5) == 0 {
                EdgeKind::Transport
            } else {
                [EdgeKind::Plain, EdgeKind::Plain, EdgeKind::Hadamard][rng.below(3)]
            };
            connect(&mut graph, pair[0].0, pair[1].0, kind)?;
        }
    }
    if ring {
        let pairs = [
            [(0, 1), (1, 2), (2, 3), (3, 0)],
            [(0, 1), (0, 1), (2, 3), (3, 2)],
        ];
        for (a, b) in pairs[rng.below(2)] {
            connect(&mut graph, nodes[a].0, nodes[b].0, EdgeKind::Plain)?;
        }
        for &(node, site) in &nodes {
            let boundary = add(&mut graph, NodeKind::Boundary, site, None)?;
            connect(&mut graph, node, boundary, EdgeKind::Plain)?;
            [&mut inputs, &mut outputs][rng.below(2)].push(boundary);
        }
    }
    // Self-loops and parallel edges can occur.
    for _ in 0..if chain || ring { 0 } else { rng.below(3) } {
        let (a, b) = (nodes[rng.below(nodes.len())], nodes[rng.below(nodes.len())]);
        let kind = if a.1 != b.1 {
            EdgeKind::Transport
        } else {
            [EdgeKind::Plain, EdgeKind::Hadamard][rng.below(2)]
        };
        connect(&mut graph, a.0, b.0, kind)?;
    }
    for _ in 0..if chain || ring { 0 } else { rng.below(4) } {
        let (node, site) = nodes[rng.below(nodes.len())];
        let boundary = add(&mut graph, NodeKind::Boundary, site, None)?;
        connect(&mut graph, boundary, node, EdgeKind::Plain)?;
        // Inserting at any position makes the boundary order differ from the ID order.
        let list = [&mut inputs, &mut outputs][rng.below(2)] as &mut Vec<_>;
        let position = rng.below(list.len() + 1);
        list.insert(position, boundary);
    }
    let (input_ids, output_ids) = (node_ids(&inputs), node_ids(&outputs));
    graph.set_boundaries(inputs, outputs)?;
    let max_steps = rng.below(12);
    let expected = format!(
        r#"{{"matrix":{},"cost":{:?},"maxSteps":{max_steps},"simplified":{},"tensor":{},"forgotten":{}}}"#,
        matrix(&graph),
        wire_cost(&graph)?.value,
        simplified(&graph, max_steps)?,
        matrix(&graph.tensor(&graph)?),
        matrix(&graph.forget_geometry()?),
    );
    Ok(format!(
        r#"{{"dimension":{dimension},"sites":[{}],"vertices":[{}],"edges":[{}],"inputs":{input_ids},"outputs":{output_ids},"expected":{expected}}}"#,
        points.join(","),
        vertices.join(","),
        edges.join(","),
    ))
}

fn main() -> Result<(), Error> {
    let mut rng = Rng(0x5eed_2026_1230);
    let cases = (0..300)
        .map(|_| case(&mut rng))
        .collect::<Result<Vec<_>, _>>()?;
    let rules = list(RuleId::ALL.iter().map(|r| format!("\"{}\"", r.as_str())));
    println!("{{\"rules\":{rules},\"cases\":[{}]}}", cases.join(",\n"));
    Ok(())
}
