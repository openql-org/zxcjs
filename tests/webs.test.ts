// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, it } from "vitest";
import { Circuit, type EdgeId, flow, Graph, init, type VertexId } from "../src/node.js";
import { expectCode, expectSame, graphMap, phase, random } from "./helpers.js";

beforeAll(() => init());

/** The diagram of a circuit, with the factor multiplied in. */
function diagram(circuit: Circuit): Graph {
  const { graph, factor } = circuit.toGraph();
  graph.multiply(factor);
  return graph;
}

function cliffordCircuit(seed: number, qubits: number, gates: number): Circuit {
  const next = random(seed);
  const circuit = new Circuit(qubits);
  while (circuit.gates.length < gates) {
    const a = next(qubits);
    const name = (["h", "s", "sx", "x", "z", "cx", "cz"] as const)[next(7)] as "h";
    circuit.add(name, String(name).startsWith("c") ? [a, (a + 1) % qubits] : [a]);
  }
  return circuit;
}

/** Tensor product of Pauli operators as a diagram. */
function paulis(axes: readonly flow.Pauli[]): Graph {
  const circuit = new Circuit(axes.length);
  axes.forEach((axis, q) => {
    if (axis !== "I") circuit.add(axis.toLowerCase() as "x" | "y" | "z", [q]);
  });
  return diagram(circuit);
}

/** The operator i^phase P_out D P_in, computed without the webs. */
function between(graph: Graph, { outputs, inputs, phase: power }: flow.BoundaryPauli) {
  const result = paulis(outputs).compose(graph).compose(paulis(inputs));
  result.multiply({ sqrt2Power: 0n, phase: phase(power, 2) });
  return graphMap(result);
}

/** Inserts an X or Z spider with phase π next to the source or the target of an edge. */
function withError(graph: Graph, edge: EdgeId, end: "source" | "target", axis: "X" | "Z"): Graph {
  const copy = graph.clone();
  const { source, target, type } = copy.snapshot().edges.find(({ id }) => id === edge) as unknown as {
    source: never; target: never; type: "plain" | "hadamard";
  };
  copy.removeEdge(edge);
  const v = copy.addVertex({ type: axis, phase: phase(1) });
  copy.addEdge(source, v, end === "source" ? "plain" : type);
  copy.addEdge(v, target, end === "source" ? type : "plain");
  return copy;
}

const EXCHANGED = { I: "I", X: "Z", Y: "Y", Z: "X" } as const;

/** Checks by the definition that every edge and vertex allows the operators of a web. */
function expectWeb(graph: Graph, { edges: operators, boundary }: flow.PauliWeb): void {
  const { vertices, edges, inputs, outputs } = graph.snapshot();
  const legs = new Map<VertexId, flow.Pauli[]>(vertices.map(({ id }) => [id, []]));
  for (const { id, source, target, type } of edges) {
    const [a, b] = operators.get(id) ?? ["I", "I"];
    expect(b).toBe(type === "hadamard" ? EXCHANGED[a] : a);
    legs.get(source)?.push(a);
    legs.get(target)?.push(b);
  }
  expect(inputs.map((v) => legs.get(v))).toEqual(boundary.inputs.map((axis) => [axis]));
  expect(outputs.map((v) => legs.get(v))).toEqual(boundary.outputs.map((axis) => [axis]));
  for (const { id, type, phase: angle } of vertices) {
    if (type === "boundary") continue;
    if (type === "H") {
      const [a, b] = legs.get(id) as [flow.Pauli, flow.Pauli];
      expect(b).toBe(EXCHANGED[a]);
      continue;
    }
    expect(["Z", "X"]).toContain(type);
    // A Z spider is fixed by X on all legs and by Z on two legs. With the phase π/2, X on all
    // legs needs a further Z. For X spiders, the axes are exchanged.
    const axes = (legs.get(id) as flow.Pauli[]).map((axis) => (type === "Z" ? axis : EXCHANGED[axis]));
    const flips = axes.filter((axis) => axis === "X" || axis === "Y").length;
    expect([0, axes.length]).toContain(flips);
    const quarters = Number(((angle?.numerator ?? 0n) * 2n) / (angle?.denominator ?? 1n));
    const odd = flips > 0 && quarters % 2 !== 0;
    expect(axes.filter((axis) => axis === "Z" || axis === "Y").length % 2).toBe(odd ? 1 : 0);
  }
}

describe("Pauli webs", () => {
  it("have operators that every edge and vertex allows", () => {
    let exchanged = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const graph = diagram(cliffordCircuit(seed, 3, 20));
      for (const web of flow.pauliWebs(graph).stabilizers) {
        expectWeb(graph, web);
        for (const [a, b] of web.edges.values()) if (a !== b) exchanged += 1;
      }
    }
    expect(exchanged).toBeGreaterThan(0);
  });

  it("tell the two ends of a hadamard edge apart", () => {
    // D = H, so that an error X at the input side is Z at the output, and the reverse.
    const graph = new Graph();
    const [i, o] = [graph.addVertex({ type: "boundary" }), graph.addVertex({ type: "boundary" })];
    const edge = graph.addEdge(i, o, "hadamard");
    graph.setBoundaries({ inputs: [i], outputs: [o] });
    for (const end of ["source", "target"] as const) {
      for (const axis of ["X", "Z"] as const) {
        const { boundary } = flow.propagate(graph, [{ edge, end, axis }]);
        const expected = graphMap(withError(graph, edge, end, axis));
        expectSame(between(graph, boundary as flow.BoundaryPauli), expected);
      }
    }
  });

  it("prove as many relations as a Clifford diagram has boundaries", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const graph = diagram(cliffordCircuit(seed, 2, 12));
      const { stabilizers, regions } = flow.pauliWebs(graph);
      expect([stabilizers.length, regions]).toEqual([4, []]);
      const map = graphMap(graph);
      for (const { boundary } of stabilizers) expectSame(between(graph, boundary), map);
    }
  });

  it("allow only their own color at other phases", () => {
    const { stabilizers } = flow.pauliWebs(diagram(new Circuit(1).add("t", [0])));
    expect(stabilizers.map(({ boundary }) => boundary)).toEqual([{ outputs: ["Z"], inputs: ["Z"], phase: 0 }]);
  });

  it("move errors to the inputs and outputs", () => {
    const next = random(7);
    for (let seed = 1; seed <= 20; seed += 1) {
      const graph = diagram(cliffordCircuit(seed, 2, 12));
      const edges = graph.snapshot().edges;
      const { id: edge } = edges[next(edges.length)] as { id: EdgeId };
      const [end, axis] = [(["source", "target"] as const)[next(2)], (["X", "Z"] as const)[next(2)]] as ["source", "X"];
      const { syndrome, boundary } = flow.propagate(graph, [{ edge, end, axis }]);
      expect(syndrome).toEqual([]);
      expectSame(between(graph, boundary as flow.BoundaryPauli), graphMap(withError(graph, edge, end, axis)));
      // Y = i X Z, where Z acts first.
      const y = flow.propagate(graph, [{ edge, end, axis: "Y" }]).boundary as flow.BoundaryPauli;
      const xz = flow.propagate(graph, [{ edge, end, axis: "Z" }, { edge, end, axis: "X" }]).boundary;
      expect(xz).toEqual({ ...y, phase: (y.phase + 3) % 4 });
    }
  });

  it("detect an error between two measurements of the same parity", () => {
    const circuit = new Circuit(4, { inputs: [0, 1] }).add("init", [2]).add("init", [3]);
    for (const a of [2, 3]) circuit.add("cx", [0, a]).add("cx", [1, a]).add("term", [a]);
    const graph = diagram(circuit);
    const { regions } = flow.pauliWebs(graph);
    expect(regions).toHaveLength(1);
    expectWeb(graph, regions[0] as flow.PauliWeb);
    expect(regions[0]?.edges.size).toBeGreaterThan(0);
    const outcomes = graph.snapshot().edges.map(({ id: edge }) => {
      const { syndrome, boundary } = flow.propagate(graph, [{ edge, axis: "X" }]);
      expect(boundary === undefined).toBe(syndrome.length > 0);
      // A detected error makes the outcomes contradict each other.
      const map = graphMap(withError(graph, edge, "source", "X"));
      expect(map.every((column) => column.every((x) => Math.abs(x) < 1e-9))).toBe(syndrome.length > 0);
      return syndrome.length;
    });
    expect(new Set(outcomes)).toEqual(new Set([0, 1]));
  });

  it("reject invalid errors and limits", () => {
    const graph = diagram(new Circuit(1).add("h", [0]));
    const { id: edge } = graph.snapshot().edges[0] as { id: EdgeId };
    expectCode(() => flow.propagate(graph, [{ edge, axis: "A" as "X" }]), "InvalidArgument");
    expectCode(() => flow.propagate(graph, [{ edge, axis: "X", end: "middle" as "source" }]), "InvalidArgument");
    expectCode(() => flow.propagate(graph, [{ edge: 999n as EdgeId, axis: "X" }]), "UnknownEdge");
    expectCode(() => flow.pauliWebs(graph, { maxWork: 0 }), "PauliFlowLimit");
  });
});
