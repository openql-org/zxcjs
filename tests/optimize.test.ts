// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, it } from "vitest";
import {
  Circuit,
  GeoZxError,
  type GeoZxErrorCode,
  Graph,
  init,
  optimize,
  type Phase,
  rewrite,
  simplify,
  type VertexId,
} from "../src/node.js";
import { circuitMap, expectSame, graphLike, graphMap, ONE, phase, randomCircuit, scaled } from "./helpers.js";

function codeOf(action: () => unknown): GeoZxErrorCode {
  try {
    action();
  } catch (error) {
    if (error instanceof GeoZxError) return error.code;
    throw error;
  }
  throw new Error("expected an error");
}

beforeAll(() => init());

const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
const unchecked = { verification: "notRequested" } as const;

describe("adjoint", () => {
  it("is the conjugate transpose", () => {
    const { graph } = randomCircuit(5, 2, 10).toGraph();
    const [map, adjoint] = [graphMap(graph), graphMap(graph.adjoint())];
    map.forEach((column, i) => {
      adjoint.forEach((row, j) => {
        expect(row[2 * i]).toBeCloseTo(column[2 * j] as number, 9);
        expect(row[2 * i + 1]).toBeCloseTo(-(column[2 * j + 1] as number), 9);
      });
    });
    expect(graph.adjoint().adjoint().snapshot()).toEqual(graph.snapshot());
  });
});

describe("graph-like diagrams", () => {
  it.each(SEEDS)("keeps the linear map in every stage (circuit %i)", (seed) => {
    const { graph } = randomCircuit(seed, 3, 16).toGraph();
    const map = graphMap(graph);

    simplify.graphLike(graph, unchecked);
    const { vertices, edges } = graph.snapshot();
    const type = new Map(vertices.map((v) => [v.id, v.type]));
    expect(new Set(type.values())).toEqual(new Set(["boundary", "Z"]));
    const pairs = new Set<string>();
    for (const { source, target, type: kind } of edges) {
      const boundary = type.get(source) === "boundary" || type.get(target) === "boundary";
      expect(kind).toBe(boundary ? "plain" : "hadamard");
      expect(source).not.toBe(target);
      pairs.add([source, target].sort().join());
    }
    expect(pairs.size).toBe(edges.length);
    expectSame(graphMap(graph), map);

    const { steps, stop } = simplify.clifford(graph, unchecked);
    expect(stop).toBe("noMatch");
    expect(graph.snapshot().vertices.length).toBe(
      vertices.length - steps.flatMap((s) => s.removedVertices).length,
    );
    expectSame(graphMap(graph), map);

    simplify.phaseGadgets(graph, unchecked);
    expectSame(graphMap(graph), map);
  });

  it("complements the neighborhood of a removed vertex", () => {
    // Vertex 0 has the neighbors 1, 2 and 3, of which 1 and 2 are joined.
    const { graph, v } = graphLike(
      [phase(1, 2), phase(0), phase(1, 4), phase(1)],
      [[0, 1], [0, 2], [0, 3], [1, 2]],
      [1, 2],
      [3],
    );
    const map = graphMap(graph);
    const step = rewrite.localComplement(graph, v[0] as VertexId);
    expect(step.removedVertices).toEqual([v[0]]);
    expect(step.semantics).toBe("exact");
    const after = graph.snapshot();
    const inner = after.edges.filter((e) => e.type === "hadamard");
    expect(inner.map((e) => [e.source, e.target].sort())).toEqual(
      expect.arrayContaining([[v[1], v[3]], [v[2], v[3]]]),
    );
    expect(inner.length).toBe(2);
    expect(after.scalar).toEqual(step.scalarAfter);
    expectSame(graphMap(graph), map);
  });

  it("pivots along an edge, also with a common neighbor", () => {
    const { graph, v } = graphLike(
      [phase(1), phase(0), phase(1, 4), phase(0), phase(1, 3)],
      [[0, 1], [0, 2], [1, 3], [0, 4], [1, 4]],
      [2, 3],
      [4],
    );
    const map = graphMap(graph);
    const step = rewrite.pivot(graph, v[0] as VertexId, v[1] as VertexId, unchecked);
    expect(step.removedVertices).toEqual([v[0], v[1]]);
    expect(step.semantics).toBe("notRequested");
    expectSame(graphMap(graph), map);
  });

  it("fuses phase gadgets on the same support, and removes them when they cancel", () => {
    const gadgets = (second: Phase) =>
      graphLike(
        [phase(0), phase(0), phase(0), phase(1, 4), phase(0), second],
        [[2, 0], [2, 1], [2, 3], [4, 0], [4, 1], [4, 5]],
        [0],
        [1],
      );
    const fused = gadgets(phase(1, 2));
    const map = graphMap(fused.graph);
    const report = simplify.phaseGadgets(fused.graph);
    expect(report.steps).toMatchObject([
      {
        support: [fused.v[0], fused.v[1]],
        phasesBefore: [phase(1, 4), phase(1, 2)],
        phaseAfter: phase(3, 4),
        leaf: fused.v[3],
      },
    ]);
    expect(report).toMatchObject({ stop: "noMatch", semantics: "exact" });
    expectSame(graphMap(fused.graph), map);

    const cancelled = gadgets(phase(-1, 4));
    const before = graphMap(cancelled.graph);
    const [step] = simplify.phaseGadgets(cancelled.graph).steps;
    expect(step?.removedVertices.length).toBe(4);
    expect(step).not.toHaveProperty("leaf");
    expectSame(graphMap(cancelled.graph), before);
  });

  it("leaves the graph as it was after an error", () => {
    const { graph } = randomCircuit(3, 3, 16).toGraph();
    const before = graph.snapshot();
    expect(codeOf(() => simplify.clifford(graph))).toBe("NotGraphLike");
    expect(codeOf(() => simplify.phaseGadgets(graph))).toBe("NotGraphLike");
    expect(codeOf(() => simplify.graphLike(graph, { maxSteps: 1 }))).toBe("GraphLikeLimit");
    expect(codeOf(() => simplify.graphLike(graph, { maxVertices: 3 }))).toBe("GraphLikeLimit");
    expect(codeOf(() => simplify.graphLike(graph, { limits: { maxEdges: 1 } }))).toBe(
      "EvaluationLimit",
    );
    expect(codeOf(() => simplify.graphLike(graph, { maxEdges: -1 }))).toBe("InvalidArgument");
    expect(graph.snapshot()).toEqual(before);

    const { graph: star, v } = graphLike([phase(1, 4), phase(0)], [[0, 1]], [1], []);
    const [t, end] = v as [VertexId, VertexId];
    expect(codeOf(() => rewrite.localComplement(star, t))).toBe("InvalidGraphRewrite");
    expect(codeOf(() => rewrite.pivot(star, t, end))).toBe("InvalidGraphRewrite");
    expect(codeOf(() => rewrite.localComplement(star, 99n as VertexId))).toBe("UnknownNode");
  });

  it("stops at maxSteps", () => {
    const { graph } = graphLike(
      [phase(1, 2), phase(1, 2), phase(0), phase(0)],
      [[0, 2], [1, 3], [2, 3]],
      [2],
      [3],
    );
    expect(simplify.clifford(graph, { maxSteps: 1 })).toMatchObject({ stop: "stepLimit" });
    expect(simplify.clifford(graph).stop).toBe("noMatch");
  });

  it("does not forget the geometry", () => {
    const graph = new Graph({ dimension: 1 });
    const [p, q] = [graph.addSite([0]), graph.addSite([1])];
    graph.addTransport(
      graph.addVertex({ type: "Z", site: p }),
      graph.addVertex({ type: "Z", site: q }),
    );
    expect(codeOf(() => simplify.graphLike(graph))).toBe("ExpectedOrdinaryZx");
  });
});

describe("extract", () => {
  it.each(SEEDS)("gives a circuit with the map of the diagram (circuit %i)", (seed) => {
    const { graph } = randomCircuit(seed, 3, 16).toGraph();
    const map = graphMap(graph);
    simplify.graphLike(graph, unchecked);
    simplify.clifford(graph, unchecked);
    const { circuit, scalar, factor } = optimize.extract(graph, unchecked);
    expect(circuit.qubits).toBe(3);
    expectSame(scaled(circuitMap(circuit), scalar, factor), map);
  });

  it("keeps a power of √2 that does not fit in the scalar", () => {
    const circuit = new Circuit(2);
    for (let i = 0; i < 600; i += 1) circuit.add("cx", [i % 2, 1 - (i % 2)]);
    // Six alternating CNOTs are the identity. The factor is left out of the diagram.
    const { graph, factor } = circuit.toGraph();
    expect(factor.sqrt2Power).toBe(600n);
    simplify.graphLike(graph, { ...unchecked, maxVertices: 2000, maxSteps: 100_000 });
    const extracted = optimize.extract(graph, unchecked);
    const { coefficients, exponent } = extracted.scalar;
    expect(coefficients).toEqual([1n, 0n, 0n, 0n]);
    expect(extracted.factor.sqrt2Power - 2n * BigInt(exponent)).toBe(-600n);
    expectSame(circuitMap(extracted.circuit), circuitMap(new Circuit(2)));
  });

  it("reduces a diagram whose scalar does not fit in 128-bit integers", () => {
    const graph = new Graph();
    // Each star is worth more than 2^10.
    for (let i = 0; i < 20; i += 1) {
      const center = graph.addVertex({ type: "Z", phase: phase(1, 2) });
      const legs = Array.from({ length: 8 }, () => ({ type: "Z", phase: phase(1, 4) }) as const);
      for (const leg of graph.addVertices(legs)) graph.addEdge(center, leg, "hadamard");
    }
    const one = graphMap(graph);
    const { steps } = simplify.clifford(graph, unchecked);
    const { factor } = graph.snapshot();
    expect(factor.sqrt2Power).not.toBe(0n);
    expect(steps.at(-1)?.factorAfter).toEqual(factor);
    const [before, after] = [one, graphMap(graph)].map(([column]) => column as Float64Array);
    expect((after?.[0] as number) / (before?.[0] as number)).toBeCloseTo(1, 9);
    expect((after?.[1] as number) / (before?.[1] as number)).toBeCloseTo(1, 9);
    const adjoint = graph.adjoint().snapshot().factor;
    expect(adjoint.sqrt2Power).toBe(factor.sqrt2Power);
  });

  it("checks the result exactly by default and reports limits", () => {
    const circuit = new Circuit(2).add("h", [0]).add("cx", [0, 1]).add("t", [1]);
    const { graph } = circuit.toGraph();
    simplify.graphLike(graph);
    expect(optimize.extract(graph).semantics).toBe("exact");
    expect(codeOf(() => optimize.extract(graph, { maxGates: 0 }))).toBe("ProgramLimit");
  });

  it("rejects a diagram with more outputs than inputs", () => {
    const { graph } = new Circuit(2, { inputs: [0] }).add("init", [1]).add("cx", [0, 1]).toGraph();
    simplify.graphLike(graph);
    expect(codeOf(() => optimize.extract(graph))).toBe("BoundaryTypeMismatch");
  });
});

describe("phases", () => {
  it("merges two T gates on the same parity into an S gate", () => {
    const circuit = new Circuit(2);
    for (let i = 0; i < 2; i += 1) circuit.add("cx", [0, 1]).add("t", [1]).add("cx", [0, 1]);
    const report = optimize.phases(circuit);
    expect(report).toMatchObject({
      tCountBefore: 2,
      tCountAfter: 0,
      cnotCountBefore: 4,
      cnotCountAfter: 2,
      mergedPhases: 1,
      semantics: "exact",
    });
    expectSame(circuitMap(report.circuit), circuitMap(circuit));
  });

  it.each(SEEDS)("keeps the linear map and the global phase (circuit %i)", (seed) => {
    const circuit = randomCircuit(seed, 3, 30, phase(2, 7));
    for (const policy of ["nonIncreasingCnot", "tCountThenCnot", "always"] as const) {
      const report = optimize.phases(circuit, { policy, ...unchecked });
      expect(report).not.toHaveProperty("tCountBefore", null);
      expectSame(circuitMap(report.circuit), circuitMap(circuit));
      if (policy === "nonIncreasingCnot") {
        expect(report.cnotCountAfter).toBeLessThanOrEqual(report.cnotCountBefore);
      }
    }
  });
});

describe("route", () => {
  const line = [[0, 1], [1, 2], [2, 3]] as const;

  it.each(SEEDS)("uses only the given couplings and keeps the map (circuit %i)", (seed) => {
    const circuit = randomCircuit(seed, 4, 20, phase(1, 3));
    for (const directed of [false, true]) {
      const report = optimize.route(circuit, line, { directed, ...unchecked });
      const cnots = report.circuit.gates.filter((g) => g.name === "cx");
      expect(report.cnotCountAfter).toBe(cnots.length);
      for (const { qubits: [control, target] } of cnots) {
        const allowed = line.some(
          ([a, b]) =>
            (a === control && b === target) || (!directed && b === control && a === target),
        );
        expect(allowed).toBe(true);
      }
      expectSame(circuitMap(report.circuit), circuitMap(circuit));
    }
  });

  it("counts what it adds", () => {
    const circuit = new Circuit(3).add("cx", [0, 2]);
    // One swap there and one back, each of three CNOTs.
    const couplings = [[0, 1], [1, 2]] as const;
    const options = { limits: { maxEdges: 1000 } };
    expect(optimize.route(circuit, couplings, options)).toMatchObject({
      swaps: 2, cnotCountBefore: 1, cnotCountAfter: 7, directionReversals: 0, addedHadamards: 0,
      semantics: "exact",
    });
    const reversed = new Circuit(2).add("cx", [1, 0]);
    expect(optimize.route(reversed, [[0, 1]], { directed: true })).toMatchObject({
      swaps: 0, directionReversals: 1, addedHadamards: 4,
    });
  });

  it("rejects what it cannot route", () => {
    const circuit = new Circuit(3).add("cx", [0, 2]).add("barrier", [0, 1]);
    expect(codeOf(() => optimize.route(circuit, [[0, 1]]))).toBe("NoRoute");
    expect(codeOf(() => optimize.route(circuit, [[0, 3]]))).toBe("InvalidQubit");
    expect(codeOf(() => optimize.route(circuit, [[1, 1]]))).toBe("InvalidQubit");
    expect(codeOf(() => optimize.route(circuit, [[0, -1]]))).toBe("InvalidArgument");
    const malformed = [[0, 1, 2], [1]] as unknown as [number, number][];
    expect(codeOf(() => optimize.route(circuit, malformed))).toBe("InvalidArgument");
    expect(codeOf(() => optimize.route(circuit, line, { maxGates: 0 }))).toBe("ProgramLimit");
    expect(codeOf(() => optimize.route(circuit, line, { maxQubits: 2 }))).toBe("ProgramLimit");
  });

  it("keeps the global phase of gates such as rz and y", () => {
    const angle = phase(1, 5);
    const circuit = new Circuit(3)
      .add("rz", [0], [angle]).add("y", [1]).add("ry", [2], [angle]).add("ch", [0, 2])
      .add("crx", [2, 1], [angle]).add("mcx", [0, 1, 2]).add("cswap", [1, 0, 2])
      .add("u3", [0], [angle, phase(1, 3), phase(-1, 7)]).add("barrier", [0, 1]);
    const phases = optimize.phases(circuit, unchecked);
    expect(phases.factor.phase.numerator).not.toBe(0n);
    expectSame(scaled(circuitMap(phases.circuit), ONE, phases.factor), circuitMap(circuit));
    const routed = optimize.route(circuit, [[0, 1], [1, 2]], unchecked);
    expectSame(scaled(circuitMap(routed.circuit), ONE, routed.factor), circuitMap(circuit));
  });

  it("translates gates with many controls within maxGates", () => {
    const circuit = new Circuit(4).add("mcx", [0, 1, 2, 3]).add("mcp", [3, 1, 0], [phase(1, 3)]);
    const { circuit: result, factor } = optimize.phases(circuit, unchecked);
    expectSame(scaled(circuitMap(result), ONE, factor), circuitMap(circuit));
    const wide = new Circuit(30).add("mcx", Array.from({ length: 30 }, (_, i) => i));
    expect(codeOf(() => optimize.phases(wide, unchecked))).toBe("ProgramLimit");
  });

  it("rejects qubits that start again after their end", () => {
    const circuit = new Circuit(1).add("term", [0]).add("init", [0]);
    expect(codeOf(() => optimize.phases(circuit))).toBe("Unsupported");
    expect(codeOf(() => optimize.route(circuit, []))).toBe("Unsupported");
  });
});
