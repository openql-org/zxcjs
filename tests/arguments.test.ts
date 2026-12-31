// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Arguments of the wrong type, as callers without type checking can pass them.
import { beforeAll, describe, expect, it } from "vitest";
import {
  analysis,
  Circuit,
  flow,
  GeoZxError,
  type GeoZxErrorCode,
  Graph,
  init,
  optimize,
  rewrite,
  simplify,
} from "../src/node.js";

function codeOf(action: () => unknown): GeoZxErrorCode | "none" {
  try {
    action();
    return "none";
  } catch (error) {
    if (error instanceof GeoZxError) return error.code;
    throw error;
  }
}

beforeAll(() => init());

const WRONG = [123, 0, 5n, null, true, {}, [], ["Z"], Symbol("Z"), () => "Z", new String("Z")];
/** Any value as an argument of any type. */
const as = (value: unknown) => value as never;

describe("arguments that must be text", () => {
  const cases: [string, (graph: Graph, wrong: unknown) => unknown][] = [
    ["vertex type", (g, x) => g.addVertex({ type: as(x) })],
    ["vertex type in a list", (g, x) => g.addVertices([{ type: "Z" }, { type: as(x) }])],
    ["edge type", (g, x) => {
      const [a, b] = g.snapshot().vertices;
      g.addEdge(as(a?.id), as(b?.id), as(x));
    }],
    ["edge type in a list", (g, x) => {
      const [a, b] = g.snapshot().vertices;
      g.addEdges([{ source: as(a?.id), target: as(b?.id), type: as(x) }]);
    }],
    ["rule to find", (g, x) => rewrite.findMatches(g, as(x))],
    ["rule to run", (g, x) => rewrite.run(g, ["ZX_HH", as(x)])],
    ["measurement", (g, x) => {
      const [a] = g.snapshot().vertices;
      flow.findPauliFlow(g, new Map([[as(a?.id), as(x)]]));
    }],
    ["measurement to validate", (g, x) => {
      const [a] = g.snapshot().vertices;
      const empty = { layers: [], corrections: new Map() };
      flow.validatePauliFlow(g, new Map([[as(a?.id), as(x)]]), empty);
    }],
    ["verification", (g, x) => simplify.graphLike(g, { verification: as(x) })],
  ];
  it.each(cases)("%s", (_, action) => {
    for (const wrong of WRONG) {
      const graph = new Graph();
      graph.addVertices([{ type: "Z" }, { type: "Z" }]);
      const before = graph.snapshot();
      // For edges, null stands for an omitted type.
      const code = codeOf(() => action(graph, wrong));
      if (wrong !== null) expect(code, typeof wrong).toBe("InvalidArgument");
      expect(["none", "InvalidArgument"]).toContain(code);
      if (code !== "none") expect(graph.snapshot()).toEqual(before);
      graph.dispose();
    }
  });

  it("options of the optimizers", () => {
    const circuit = new Circuit(2).add("cx", [0, 1]);
    for (const wrong of WRONG) {
      if (wrong === null) continue; // stands for an omitted option
      expect(codeOf(() => optimize.phases(circuit, { policy: as(wrong) }))).toBe("InvalidArgument");
      if (wrong === true) continue;
      const route = () => optimize.route(circuit, [[0, 1]], { directed: as(wrong) });
      expect(codeOf(route)).toBe("InvalidArgument");
    }
    expect(optimize.phases(circuit).circuit.gates.length).toBe(1);
  });
});

it("keeps a graph usable after composing it with something else", () => {
  const graph = new Graph();
  const disposed = new Graph();
  disposed.dispose();
  for (const wrong of [...WRONG, undefined, Object.create(Graph.prototype)]) {
    expect(codeOf(() => graph.compose(as(wrong)))).toBe("InvalidArgument");
    expect(codeOf(() => graph.tensor(as(wrong)))).toBe("InvalidArgument");
  }
  expect(codeOf(() => graph.compose(disposed))).toBe("Disposed");
  expect(codeOf(() => graph.tensor(disposed))).toBe("Disposed");
  expect(graph.tensor(graph).snapshot().vertices).toEqual([]);
});

it("keeps powers of √2 exactly beyond the safe integers", () => {
  const root = new Graph();
  const i = { numerator: 1n, denominator: 2n };
  // A spider with 32 neighbors, all with the phase π/2, is 1 + i = √2 · exp(iπ/4): each neighbor
  // gives exp(±iπ/4), where the sign depends on the state of the spider in the middle.
  const spiders = Array.from({ length: 33 }, () => ({ type: "Z", phase: i }) as const);
  const [middle, ...others] = root.addVertices(spiders);
  for (const other of others) root.addEdge(as(middle), other, "hadamard");
  // Two spiders with an H edge are √2.
  const pairs = Array.from({ length: 300 }, () => {
    const [a, b] = root.addVertices([{ type: "Z" }, { type: "Z" }]);
    root.addEdge(as(a), as(b), "hadamard");
    return [a, b] as const;
  });
  // In this order the factor never fits in the scalar.
  const unchecked = { verification: "notRequested" } as const;
  rewrite.localComplement(root, as(middle), unchecked);
  for (const [a, b] of pairs) rewrite.pivot(root, as(a), as(b), unchecked);
  simplify.clifford(root, unchecked);

  let graph = root;
  let count = 1n;
  for (let doublings = 0; doublings <= 60; doublings += 1) {
    const { vertices, scalar, factor } = graph.snapshot();
    expect(vertices).toEqual([]);
    expect(scalar).toEqual({ coefficients: [1n, 0n, 0n, 0n], exponent: 0 });
    expect(factor.sqrt2Power).toBe(301n * count);
    const { numerator, denominator } = factor.phase;
    expect((numerator * 4n) / denominator).toBe(count % 8n);
    graph = graph.tensor(graph).tensor(root);
    count = 2n * count + 1n;
  }
  expect(BigInt(Number(301n * count))).not.toBe(301n * count);
  expect(graph.adjoint().snapshot().factor.sqrt2Power).toBe(301n * count);
});

it("rejects qubits that a circuit does not have", () => {
  const circuit = new Circuit(2);
  for (const wrong of [-1, 2, 0.5, Number.NaN, "0", 0n, null]) {
    expect(codeOf(() => circuit.add("x", [as(wrong)])), String(wrong)).toBe("InvalidArgument");
    expect(codeOf(() => new Circuit(2, { inputs: [as(wrong)] })), String(wrong)).toBe("InvalidArgument");
  }
  expect(circuit.gates).toEqual([]);
  expect(() => new Circuit(1).add("init", [0])).toThrowError("init on qubit 0, which exists");
  const ended = new Circuit(1).add("term", [0]);
  expect(() => ended.add("x", [0])).toThrowError("x on qubit 0, which does not exist");
});

it("rejects IDs that no graph issues", () => {
  const graph = new Graph();
  const v = graph.addVertex({ type: "Z" });
  graph.addEdge(v, v);
  const before = graph.snapshot();
  // WASM would truncate the last one to 0, which is a vertex and an edge here.
  for (const wrong of [0, "0", null, undefined, -1n, 1n << 64n]) {
    const id = as(wrong);
    for (const call of [
      () => graph.addEdge(id, v),
      () => graph.addEdge(v, id),
      () => graph.addEdges([{ source: id, target: v }]),
      () => graph.addEdges([{ source: v, target: id }]),
      () => graph.removeEdge(id),
      () => graph.removeVertex(id),
      () => graph.setBoundaries({ inputs: [id], outputs: [] }),
    ]) expect(codeOf(call), `${String(wrong)} ${call}`).toBe("InvalidArgument");
  }
  expect(graph.snapshot()).toEqual(before);
});

it("rejects bits and axes that do not exist", () => {
  const circuit = new Circuit(1);
  for (const wrong of [2, -1, true, "1", null]) {
    expect(() => analysis.amplitude(circuit, [as(wrong)], [0])).toThrowError("a bit must be 0 or 1");
    expect(() => analysis.amplitude(circuit, [0], [as(wrong)])).toThrowError("a bit must be 0 or 1");
  }
  const graph = new Graph();
  const v = graph.addVertex({ type: "Z" });
  const edge = graph.addEdge(v, v);
  for (const axis of ["", "XX", "x", 1]) {
    expect(() => flow.propagate(graph, [{ edge, axis: as(axis) }])).toThrowError(`unknown axis: ${axis}`);
  }
});
