// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, test } from "vitest";
import {
  Circuit,
  flow,
  geometry,
  Graph,
  init,
  quantitative,
  rewrite,
  type SiteId,
  spectrum,
  type VertexId,
} from "../src/node.js";
import { circuitMap, expectSame, graphMap, phase, random, scaled } from "./helpers.js";
import type { Vector } from "./simulate.js";

beforeAll(() => init());

const fails = (code: string) => expect.objectContaining({ code });
const SQUARE = [[0, 0], [1, 0], [1, 1], [0, 1]];

/** The rank of a state as a matrix between two sets of qubits, by elimination on amplitudes. */
function flatteningRank(state: Vector, side: readonly boolean[]): number {
  const n = side.length;
  const index = (value: number, wanted: boolean) =>
    side.reduce((bits, s, q) => (s === wanted ? bits * 2 + ((value >> (n - 1 - q)) & 1) : bits), 0);
  const count = side.filter(Boolean).length;
  const [rows, columns] = [2 ** count, 2 ** (n - count)];
  const m: Vector[] = Array.from({ length: rows }, () => new Float64Array(2 * columns));
  for (let i = 0; i < 2 ** n; i++) {
    const [row, column] = [m[index(i, true)] as Float64Array, 2 * index(i, false)];
    row[column] = state[2 * i] as number;
    row[column + 1] = state[2 * i + 1] as number;
  }
  let rank = 0;
  for (let c = 0; c < columns && rank < rows; c++) {
    const size = (r: number) => Math.hypot(m[r]?.[2 * c] as number, m[r]?.[2 * c + 1] as number);
    let pivot = rank;
    for (let r = rank; r < rows; r++) if (size(r) > size(pivot)) pivot = r;
    if (size(pivot) < 1e-9) continue;
    [m[rank], m[pivot]] = [m[pivot] as Float64Array, m[rank] as Float64Array];
    const top = m[rank] as Float64Array;
    const [x, y] = [top[2 * c] as number, top[2 * c + 1] as number];
    for (let r = rank + 1; r < rows; r++) {
      const row = m[r] as Float64Array;
      const [u, v] = [row[2 * c] as number, row[2 * c + 1] as number];
      const [re, im] = [(u * x + v * y) / (x * x + y * y), (v * x - u * y) / (x * x + y * y)];
      for (let k = c; k < columns; k++) {
        const [s, t] = [top[2 * k] as number, top[2 * k + 1] as number];
        row[2 * k] = (row[2 * k] as number) - (re * s - im * t);
        row[2 * k + 1] = (row[2 * k + 1] as number) - (re * t + im * s);
      }
    }
    rank++;
  }
  return rank;
}

const sides = (n: number) =>
  Array.from({ length: 2 ** n }, (_, mask) => Array.from({ length: n }, (_, q) => ((mask >> q) & 1) === 1));

/** A vector with real entries, given for each basis state with qubit 0 as the first bit. */
function realState(n: number, amplitude: (bits: number[]) => number): Vector {
  const state = new Float64Array(2 ** (n + 1));
  for (let i = 0; i < 2 ** n; i++) {
    state[2 * i] = amplitude(Array.from({ length: n }, (_, q) => (i >> (n - 1 - q)) & 1));
  }
  return state;
}

function randomAdjacency(n: number, next: (n: number) => number): number[][] {
  const matrix = Array.from({ length: n }, () => Array<number>(n).fill(0));
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < a; b++) {
      const bit = next(2);
      (matrix[a] as number[])[b] = bit;
      (matrix[b] as number[])[a] = bit;
    }
  }
  return matrix;
}

/** A Z spider at `hub` with a transport to an output at each of the sites. */
function star(points: number[][], hub: number[], angle = phase(0)) {
  const graph = new Graph({ dimension: hub.length });
  const center = graph.addSite(hub);
  const sites = points.map((point) => graph.addSite(point));
  const z = graph.addVertex({ type: "Z", site: center, phase: angle });
  const outputs = sites.map((site) => graph.addVertex({ type: "boundary", site }));
  for (const output of outputs) graph.addTransport(z, output);
  graph.setBoundaries({ inputs: [], outputs });
  return { graph, z, center, sites };
}

describe("cut ranks", () => {
  test("graph states agree with the rank of their amplitudes", () => {
    const next = random(7);
    for (let i = 0; i < 12; i++) {
      const n = 2 + (i % 4);
      const adjacency = randomAdjacency(n, next);
      const state = realState(n, (bits) => {
        let sign = 1;
        for (let a = 0; a < n; a++) {
          for (let b = 0; b < a; b++) if (adjacency[a]?.[b] && bits[a] && bits[b]) sign = -sign;
        }
        return sign;
      });
      const placed = spectrum.graphState(adjacency);
      expect([placed.factors, placed.dimension]).toEqual([n, 0]);
      for (const side of sides(n)) {
        expect(2 ** placed.log2CutRank(side)).toBe(flatteningRank(state, side));
      }
      placed.dispose();
    }
  });

  test("CSS states agree with the rank of their amplitudes", () => {
    for (const generator of [
      [[1, 1, 1]],
      [[1, 1, 0, 0], [0, 1, 1, 1]],
      [[1, 0, 1, 1, 0], [0, 1, 0, 1, 1], [0, 0, 1, 1, 1]],
    ]) {
      const n = generator[0]?.length as number;
      const words = sides(generator.length).map((use) =>
        Array.from({ length: n }, (_, q) => generator.reduce((sum, row, r) => sum ^ (use[r] ? (row[q] as number) : 0), 0)).join(),
      );
      const state = realState(n, (bits) => (words.includes(bits.join()) ? 1 : 0));
      const placed = spectrum.cssState(generator);
      for (const side of sides(n)) {
        expect(2 ** placed.log2CutRank(side)).toBe(flatteningRank(state, side));
      }
      placed.dispose();
    }
  });

  test("diagrams agree with the rank of their linear maps", () => {
    const next = random(11);
    for (let i = 0; i < 12; i++) {
      const graph = new Graph();
      const spiders = graph.addVertices(
        Array.from({ length: 3 }, () => ({ type: "Z" as const, phase: phase(next(8), 4) })),
      );
      const outputs: VertexId[] = [];
      for (const [k, z] of spiders.entries()) {
        for (let copies = 0; copies <= next(2); copies++) {
          const output = graph.addVertex({ type: "boundary" });
          graph.addEdge(z, output);
          outputs.splice(next(outputs.length + 1), 0, output);
        }
        for (const other of spiders.slice(0, k)) if (next(2)) graph.addEdge(z, other, "hadamard");
      }
      graph.setBoundaries({ inputs: [], outputs });
      const placed = spectrum.fromGraph(graph);
      expect(placed.factors).toBe(outputs.length);
      for (const side of sides(outputs.length)) {
        expect(2 ** placed.log2CutRank(side)).toBe(flatteningRank(graphMap(graph)[0] as Vector, side));
      }
      placed.dispose();
      graph.dispose();
    }
  });

  test("diagrams that are not such states are rejected", () => {
    const graph = new Graph();
    const x = graph.addVertex({ type: "X" });
    const output = graph.addVertex({ type: "boundary" });
    graph.addEdge(x, output);
    graph.setBoundaries({ inputs: [], outputs: [output] });
    expect(() => spectrum.fromGraph(graph)).toThrow(fails("InvalidGraphState"));
    const { graph: gate } = new Circuit(1).add("t", [0]).toGraph();
    expect(() => spectrum.fromGraph(gate)).toThrow(fails("InvalidGraphState"));
    gate.validate();
  });
});

test("circuits with qubits that start and end within them are compared as diagrams", () => {
  const diagram = (circuit: Circuit) => {
    const { graph, factor } = circuit.toGraph();
    graph.multiply(factor);
    return graph;
  };
  const through = (name: "s" | "sdg") =>
    new Circuit(2, { inputs: [0] }).add("init", [1]).add("cx", [0, 1]).add(name, [1]).add("cx", [0, 1]).add("term", [1]);
  const gate = diagram(new Circuit(1).add("s", [0]));
  expect(quantitative.compare(gate, diagram(through("s"))).semantics).toEqual({ relation: "equal" });
  expect(quantitative.compare(gate, diagram(through("sdg"))).semantics).toEqual({ relation: "different" });
});

describe("geometric evaluation", () => {
  test("a line gives the length weighted by the ranks", () => {
    // All cuts between the ends of a GHZ state have rank 2.
    const ghz = spectrum.cssState([[1, 1, 1]], [[0], [1], [3]]);
    expect(ghz.estimate()).toEqual({ value: 3, method: "line" });
    expect(ghz.projectionIntegral([-2])).toBe(6);
    // Two pairs, on 0 to 2 and on 1 to 4.
    const pairs = spectrum.graphState([[0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 1], [0, 0, 1, 0]], [[0], [2], [1], [4]]);
    expect(pairs.estimate().value).toBe(2 + 3);
  });

  test("in the plane, a GHZ state gives half the perimeter of its hull", () => {
    const near = (state: spectrum.PlacedState, value: number) => {
      const estimate = state.estimate({ planarDirections: 1000 });
      expect(estimate).toMatchObject({ method: "planarMidpoint", directions: 2000 });
      expect(Math.abs(estimate.value - value)).toBeLessThan(1e-5);
    };
    near(spectrum.cssState([[1, 1, 1]], [[0, 0], [1, 0], [0.5, Math.sqrt(3) / 2]]), 1.5);
    near(spectrum.cssState([[1, 1, 1, 1]], SQUARE), 2);
    // The states (a, a+b, b, b): the known value on the unit square is 1 + √2.
    near(spectrum.cssState([[1, 1, 0, 0], [0, 1, 1, 1]], SQUARE), 1 + Math.SQRT2);
  });

  test("a diagram is placed at the sites of its outputs", () => {
    const { graph } = star(SQUARE, [0.5, 0.5], phase(1, 4));
    const placed = spectrum.fromGraph(graph);
    expect([placed.factors, placed.dimension]).toEqual([4, 2]);
    expect(placed.estimate().value).toBeCloseTo(2, 4);
    // The star is a realization, so it costs at least as much.
    expect(geometry.wireCost(graph).value).toBeCloseTo(2 * Math.SQRT2, 12);
  });

  test("in space, samples are repeatable and near the exact value", () => {
    // A pair at distance 3: the functional is the distance.
    const pair = spectrum.graphState([[0, 1], [1, 0]], [[0, 0, 0], [1, 2, 2]]);
    const seed = 2n ** 64n - 1n;
    const estimate = pair.estimate({ seed, gaussianSamples: 20_000 });
    if (estimate.method !== "gaussianMonteCarlo") throw new Error(estimate.method);
    expect(estimate).toMatchObject({ seed, samples: 20_000 });
    expect(Math.abs(estimate.value - 3)).toBeLessThan(5 * estimate.standardError);
    // For a normal variable, the variance of √(π/2)·3·|g| is 9·(π/2 - 1).
    expect(estimate.sampleVariance / (9 * (Math.PI / 2 - 1))).toBeCloseTo(1, 1);
    expect(estimate.standardError).toBeCloseTo(Math.sqrt(estimate.sampleVariance / 20_000), 12);
    expect(pair.estimate({ seed, gaussianSamples: 20_000 })).toEqual(estimate);
    expect(pair.estimate({ seed: 1n, gaussianSamples: 20_000 }).value).not.toBe(estimate.value);
  });

  test("dimension 0 gives 0", () => {
    const state = spectrum.graphState([[0, 1], [1, 0]]);
    expect(state.estimate()).toEqual({ value: 0, method: "zeroDimensional" });
    expect(spectrum.graphState([]).factors).toBe(0);
  });

  test("arguments are checked and the state stays usable", () => {
    const pair = [[0, 1], [1, 0]];
    const invalid = fails("InvalidArgument");
    // As bytes, 256 and 0.5 would silently become 0.
    for (const bad of [256, 0.5, "1", true, undefined]) {
      expect(() => spectrum.graphState([[0, bad as number], [1, 0]])).toThrow(invalid);
    }
    expect(() => spectrum.graphState([[0, 1], [1]])).toThrow(invalid);
    expect(() => spectrum.graphState(pair, [[0]])).toThrow(invalid);
    expect(() => spectrum.graphState(pair, [[]])).toThrow("each factor needs one point");
    expect(() => spectrum.graphState(pair, [[0], [0, 1]])).toThrow(invalid);
    expect(() => spectrum.graphState(pair, [[0], ["1" as unknown as number]])).toThrow(invalid);
    expect(() => spectrum.graphState(pair, [[0], [NaN]])).toThrow(fails("NonFiniteCoordinate"));
    expect(() => spectrum.graphState([[0, 1], [0, 0]])).toThrow(fails("InvalidGraphState"));
    expect(() => spectrum.graphState([[0, 1, 0]])).toThrow(fails("InvalidGraphState"));
    expect(() => spectrum.cssState([[1, 1], [1, 1]])).toThrow(fails("DependentGenerators"));
    expect(() => spectrum.cssState([[1, 1]], undefined, { maxEntries: 1 })).toThrow(fails("RankLimit"));

    const state = spectrum.graphState(pair, [[0, 0, 0], [1, 0, 0]]);
    expect(() => state.log2CutRank([true])).toThrow(fails("InvalidCut"));
    expect(() => state.log2CutRank([1, 0] as unknown as boolean[])).toThrow(invalid);
    expect(() => state.projectionIntegral([1])).toThrow(fails("DimensionMismatch"));
    for (const seed of [-1n, 2n ** 64n, 1 as unknown as bigint]) {
      expect(() => state.estimate({ seed })).toThrow(invalid);
    }
    expect(() => state.estimate({ gaussianSamples: 1 })).toThrow(fails("InvalidIntegrationSettings"));
    expect(() => state.estimate({ maxCutEvaluations: 10 })).toThrow(fails("SpectrumLimit"));
    expect(state.log2CutRank([true, false])).toBe(1);
    state.dispose();
    state.dispose();
    expect(() => state.log2CutRank([true, false])).toThrow(fails("Disposed"));
  });
});

describe("quantitative comparison", () => {
  /** A wire between two sites through a third one, with a phase there. */
  function wire(via: number[] | undefined, angle = phase(0)) {
    const graph = new Graph({ dimension: 2 });
    const [a, b] = [graph.addSite([0, 0]), graph.addSite([4, 0])];
    const middle = graph.addSite(via ?? [9, 9]);
    const input = graph.addVertex({ type: "boundary", site: a });
    const output = graph.addVertex({ type: "boundary", site: b });
    if (via) {
      const z = graph.addVertex({ type: "Z", site: middle, phase: angle });
      graph.addTransport(input, z);
      graph.addTransport(z, output);
    } else {
      graph.addTransport(input, output);
    }
    graph.setBoundaries({ inputs: [input], outputs: [output] });
    return graph;
  }

  test("equal maps have the increase of the cost as distance", () => {
    const [direct, detour] = [wire(undefined), wire([0, 3])];
    const there = quantitative.compare(direct, detour);
    expect(there).toEqual({
      semantics: { relation: "equal" },
      costs: {
        before: { value: 4, transportCount: 1 },
        after: { value: 8, transportCount: 2 },
        delta: 4,
        tolerance: 1e-12 + 8e-12,
        ordering: "estimatedIncrease",
      },
      distance: 4,
    });
    const back = quantitative.compare(detour, direct);
    expect(back).toMatchObject({ distance: 0, costs: { delta: -4, ordering: "estimatedDecrease" } });
    const wide = quantitative.compareCosts(direct, detour, { tolerance: { absolute: 1, relative: 0.5 } });
    expect(wide).toMatchObject({ delta: 4, tolerance: 5, ordering: "withinTolerance" });
    expect(quantitative.compare(direct, direct).distance).toBe(0);
  });

  test("different and unknown maps are told apart", () => {
    const [direct, t, third] = [wire(undefined), wire([0, 3], phase(1, 4)), wire([0, 3], phase(1, 3))];
    expect(quantitative.compare(direct, t)).toMatchObject({
      semantics: { relation: "different" },
      distance: Infinity,
    });
    const unknown = quantitative.compare(direct, third);
    expect(unknown.semantics).toEqual({ relation: "unknown", reason: "UnsupportedPhase" });
    expect("distance" in unknown).toBe(false);
    expect(unknown.costs.delta).toBe(4);
    expect(quantitative.semanticEqual(direct, t, { maxEdges: 1 })).toEqual({
      relation: "unknown",
      reason: "EvaluationLimit",
    });
  });

  test("boundaries at other sites cannot be compared", () => {
    const direct = wire(undefined);
    const turned = direct.adjoint();
    expect(() => quantitative.semanticEqual(direct, turned)).toThrow(fails("BoundaryTypeMismatch"));
    expect(quantitative.compareCosts(direct, turned).delta).toBe(0);
  });

  test("rewriting lowers the cost with a reason for each step", () => {
    const graph = wire([0, 3]);
    const [before, original] = [graphMap(graph), graph.clone()];
    const { steps, stop } = quantitative.run(graph, [...rewrite.ZX_RULES, ...rewrite.GEOMETRIC_RULES]);
    expect(stop).toBe("noMatch");
    expect(steps.length).toBeGreaterThan(0);
    let cost = 8;
    for (const step of steps) {
      expect(step.costs.before.value).toBeCloseTo(cost, 12);
      expect(step.costs.after.value).toBeLessThanOrEqual(cost + 1e-12);
      expect(step.rewrite.semantics).toBe("exact");
      cost = step.costs.after.value;
    }
    expect(cost).toBe(4);
    expectSame(graphMap(graph), before);
    // The same steps as without the costs, and the IDs stay valid.
    const plain = rewrite.run(original, [...rewrite.ZX_RULES, ...rewrite.GEOMETRIC_RULES]);
    expect(steps.map((step) => step.rewrite)).toEqual(plain.steps);
    expect(graph.snapshot()).toEqual(original.snapshot());
    for (const { id } of graph.snapshot().edges) graph.removeEdge(id);
  });

  test("a match is applied once, in its own graph", () => {
    const graph = new Graph({ dimension: 1 });
    const [a, via, b] = [0, 5, 2].map((x) => graph.addSite([x])) as [SiteId, SiteId, SiteId];
    const [start, z, end] = [
      graph.addVertex({ type: "boundary", site: a }),
      graph.addVertex({ type: "identity", site: via }),
      graph.addVertex({ type: "boundary", site: b }),
    ];
    graph.addTransport(start, z);
    graph.addTransport(z, end);
    graph.setBoundaries({ inputs: [start], outputs: [end] });
    const other = graph.clone();
    const [match] = rewrite.findMatches(graph, "GEO_TRANSPORT_DIRECT");
    if (!match) throw new Error("no match");
    expect(match.vertices).toContain(z);
    expect(() => quantitative.apply(other, match)).toThrow(fails("InvalidArgument"));
    const step = quantitative.apply(graph, match);
    expect(step.rewrite.removedVertices).toEqual([z]);
    expect(step.rewrite.cost.relation).toEqual({ type: "triangleInequality", via });
    expect(step.costs).toMatchObject({ before: { value: 8 }, after: { value: 2 }, delta: -6 });
    expect(() => quantitative.apply(graph, match)).toThrow(fails("StaleRewriteMatch"));
    match.dispose();
    expect(() => quantitative.apply(graph, match)).toThrow(fails("Disposed"));
    graph.validate();
  });

  test("errors leave the graphs usable and unchanged", () => {
    const [direct, third] = [wire(undefined), wire([0, 3], phase(1, 3))];
    const before = third.snapshot();
    expect(() => quantitative.run(third, ["GEO_RELOCATE"])).toThrow(fails("UnsupportedPhase"));
    for (const [tolerance, code] of [
      [{ absolute: -1, relative: 0 }, "InvalidTolerance"],
      [{ absolute: 0, relative: NaN }, "InvalidTolerance"],
      [{ absolute: "1", relative: 0 }, "InvalidArgument"],
      [{ absolute: 1 }, "InvalidArgument"],
    ] as const) {
      const options = { tolerance: tolerance as quantitative.Tolerance };
      expect(() => quantitative.compare(third, direct, options)).toThrow(fails(code));
    }
    const wrong = [5 as unknown as "ZX_HH"];
    expect(() => quantitative.run(third, wrong)).toThrow(fails("InvalidArgument"));
    expect(() => quantitative.compareCosts(third, {} as Graph)).toThrow(fails("InvalidArgument"));
    const gone = new Graph();
    gone.dispose();
    expect(() => quantitative.compareCosts(third, gone)).toThrow(fails("Disposed"));
    expect(third.snapshot()).toEqual(before);
  });
});

describe("computation at one of several sites", () => {
  /** H, then CX, then T, with the first qubit moving to the second and back. */
  function spread() {
    const graph = new Graph({ dimension: 2 });
    const [p, q, hub] = [graph.addSite([0, 0]), graph.addSite([2, 0]), graph.addSite([1, 0])];
    const at = (type: "Z" | "X" | "H" | "boundary", site: SiteId, angle?: ReturnType<typeof phase>) =>
      graph.addVertex({ type, site, ...(angle && { phase: angle }) });
    const [i0, i1, o0, o1] = [at("boundary", p), at("boundary", q), at("boundary", p), at("boundary", q)];
    const [h, control, target, t] = [at("H", p), at("Z", q), at("X", q), at("Z", p, phase(1, 4))];
    graph.addEdge(i0, h);
    graph.addTransport(h, control);
    graph.addEdge(control, target);
    graph.addEdge(i1, target);
    graph.addEdge(target, o1);
    graph.addTransport(control, t);
    graph.addEdge(t, o0);
    graph.setBoundaries({ inputs: [i0, i1], outputs: [o0, o1] });
    return { graph, p, q, hub };
  }

  const boundarySites = (graph: Graph) => {
    const { vertices, inputs, outputs } = graph.snapshot();
    const sites = new Map(vertices.map(({ id, site }) => [id, site]));
    return [...inputs, ...outputs].map((id) => sites.get(id));
  };

  test("the map, the boundary sites and the given graph are kept", () => {
    const { graph, p, q, hub } = spread();
    const [before, map] = [graph.snapshot(), graphMap(graph)];
    const located = geometry.normalizeAt(graph, hub);
    expect(graph.snapshot()).toEqual(before);
    expect(located.semantics).toBe("exact");
    const check = (diagram: Graph) => {
      expectSame(graphMap(diagram), map);
      expect(boundarySites(diagram)).toEqual([p, q, p, q]);
      expect(diagram.snapshot().sites).toEqual(before.sites);
      expect(quantitative.semanticEqual(graph, diagram)).toEqual({ relation: "equal" });
      // Four boundaries at distance 1 from the hub.
      expect(geometry.wireCost(diagram)).toEqual({ value: 4, transportCount: 4 });
    };
    check(located.toGraph());
    const report = located.clifford();
    expect(report.stop).toBe("noMatch");
    check(located.toGraph());

    const result = located.extract();
    check(result.graph);
    expect(result.semantics).toBe("exact");
    expectSame(scaled(circuitMap(result.circuit), result.scalar, result.factor), map);
  });

  test("the logical diagram is an independent copy with the same flows", () => {
    const { graph, hub } = spread();
    const located = geometry.normalizeAt(graph, hub);
    const logical = located.logical();
    expect(logical.dimension).toBe(0);
    expectSame(graphMap(logical), graphMap(graph));
    const [gflow, pauli] = [located.findGflow(), located.findPauliFlow()];
    if (!gflow.found || !pauli.found) throw new Error("no flow");
    flow.validateGflow(logical, gflow.flow);
    flow.validatePauliFlow(logical, flow.xyMeasurements(logical), pauli.flow);
    expect(() => located.findGflow({ maxVertices: 1 })).toThrow(fails("GFlowLimit"));
    for (const { id } of logical.snapshot().vertices) logical.removeVertex(id);
    expect(located.logical().snapshot().vertices.length).toBeGreaterThan(0);
  });

  test("a step limit and skipped comparisons are reported", () => {
    // Two spiders with phase π/2 in a row, which local complementation removes.
    const graph = new Graph({ dimension: 1 });
    const [a, b] = [graph.addSite([0]), graph.addSite([1])];
    const ids = [0, 1, 1, 0].map((n) => graph.addVertex({ type: "Z", site: a, phase: phase(n, 2) }));
    const input = graph.addVertex({ type: "boundary", site: b });
    const output = graph.addVertex({ type: "boundary", site: a });
    graph.addTransport(input, ids[0] as VertexId);
    for (let i = 0; i < 3; i++) graph.addEdge(ids[i] as VertexId, ids[i + 1] as VertexId, "hadamard");
    graph.addEdge(ids[3] as VertexId, output);
    graph.setBoundaries({ inputs: [input], outputs: [output] });
    const located = geometry.normalizeAt(graph, a);
    expect(located.clifford({ maxSteps: 0 })).toEqual({ stop: "stepLimit", steps: [] });
    expect(located.semantics).toBe("exact");
    const { steps } = located.clifford({ verification: "notRequested" });
    expect(steps.length).toBeGreaterThan(0);
    expect(located.semantics).toBe("notRequested");
    expectSame(graphMap(located.toGraph()), graphMap(graph));
  });

  test("arguments are checked, and errors keep the diagram", () => {
    const { graph, hub } = spread();
    expect(() => geometry.normalizeAt(graph, 99n as SiteId)).toThrow(fails("UnknownSite"));
    expect(() => geometry.normalizeAt(graph, 0 as unknown as SiteId)).toThrow(fails("InvalidArgument"));
    expect(() => geometry.normalizeAt(graph, hub, { maxVertices: 1 })).toThrow(fails("GraphLikeLimit"));
    const located = geometry.normalizeAt(graph, hub);
    const before = located.toGraph().snapshot();
    expect(() => located.extract({ maxGates: 0 })).toThrow(fails("ExtractionLimit"));
    expect(() => located.clifford({ maxSteps: -1 })).toThrow(fails("InvalidArgument"));
    expect(located.toGraph().snapshot()).toEqual(before);
    located.dispose();
    located.dispose();
    expect(() => located.toGraph()).toThrow(fails("Disposed"));
    expect(() => located.semantics).toThrow(fails("Disposed"));
  });
});
