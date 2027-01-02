// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, it } from "vitest";
import {
  Circuit,
  flow,
  GeoZxError,
  type GeoZxErrorCode,
  Graph,
  init,
  type MeasurementPattern,
  type Phase,
  simplify,
  type VertexId,
} from "../src/node.js";
import { expectSame, graphLike, graphMap, phase, randomCircuit, scaled } from "./helpers.js";
import { radians, type Vector } from "./simulate.js";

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

function reduced(seed: number, qubits: number, gates: number, angle?: Phase): Graph {
  const { graph } = randomCircuit(seed, qubits, gates, angle).toGraph();
  simplify.graphLike(graph, unchecked);
  simplify.clifford(graph, unchecked);
  return graph;
}

function found(search: flow.FlowSearch): flow.Flow {
  if (!search.found) throw new Error(`no flow: ${search.blocked}`);
  return search.flow;
}

/** Neighbors along H edges, and the spiders at the inputs and outputs. */
function openGraph(graph: Graph) {
  const { vertices, edges, inputs, outputs } = graph.snapshot();
  const neighbors = new Map<VertexId, Set<VertexId>>(
    vertices.filter((v) => v.type === "Z").map((v) => [v.id, new Set()]),
  );
  const ends = new Map<VertexId, VertexId>();
  for (const { source, target } of edges) {
    const [a, b] = [neighbors.get(source), neighbors.get(target)];
    if (a && b) {
      a.add(target);
      b.add(source);
    } else ends.set(a ? target : source, a ? source : target);
  }
  const spiders = (list: readonly VertexId[]) => new Set(list.map((v) => ends.get(v) as VertexId));
  return { neighbors, inputs: spiders(inputs), outputs: spiders(outputs) };
}

/**
 * Checks the definition of a Pauli flow (Mitosek and Backens, arXiv:2410.23439, Definition 2.4).
 * With only XY measurements it is that of a gflow.
 */
function expectFlow(graph: Graph, measurements: flow.Measurements, result: flow.Flow): void {
  const { neighbors, inputs, outputs } = openGraph(graph);
  const layer = new Map(result.layers.flatMap((list, i) => list.map((v) => [v, i] as const)));
  expect(result.layers.flat().length).toBe(neighbors.size);
  expect([...layer.keys()].sort()).toEqual([...neighbors.keys()].sort());
  expect(new Set(result.layers[0])).toEqual(outputs);
  expect([...result.corrections.keys()].sort()).toEqual([...measurements.keys()].sort());
  for (const [u, set] of result.corrections) {
    const inSet = (v: VertexId) => set.includes(v);
    const odd = (v: VertexId) => set.filter((w) => neighbors.get(w)?.has(v)).length % 2 === 1;
    expect(set.some((v) => inputs.has(v))).toBe(false);
    const allowed = { XY: "01", XZ: "11", YZ: "10", X: "01 11", Y: "01 10", Z: "10 11" };
    const bits = (v: VertexId) => `${Number(inSet(v))}${Number(odd(v))}`;
    expect(allowed[measurements.get(u) as flow.Measurement]).toContain(bits(u));
    for (const v of neighbors.keys()) {
      if (v === u || (layer.get(v) as number) < (layer.get(u) as number)) continue;
      // What a vertex measured before or together with u may receive.
      const quiet = { XY: "00", XZ: "00", YZ: "00", X: "00 10", Y: "00 11", Z: "00 01" };
      expect(quiet[measurements.get(v) as flow.Measurement]).toContain(bits(v));
    }
  }
}

const allXY = (graph: Graph): flow.Measurements =>
  new Map([...flow.xyMeasurements(graph).keys()].map((v) => [v, "XY"]));

describe("flows", () => {
  it("finds the order of a line", () => {
    const { graph, v } = graphLike(
      [phase(1, 4), phase(1, 2), phase(1), phase(0)], [[0, 1], [1, 2], [2, 3]], [0], [3],
    );
    const [a, b, c, d] = v as [VertexId, VertexId, VertexId, VertexId];
    expect(flow.findGflow(graph)).toEqual({
      found: true,
      flow: {
        layers: [[d], [c], [b], [a]],
        // A focused gflow: the correction of a also undoes its effect on c.
        corrections: new Map([[a, [b, d]], [b, [c]], [c, [d]]]),
      },
    });
    expect(flow.xyMeasurements(graph)).toEqual(new Map([[a, "XY"], [b, "Y"], [c, "X"]]));
  });

  it.each(SEEDS)("satisfies the definition (circuit %i)", (seed) => {
    const graph = reduced(seed, 3, 24);
    const gflow = found(flow.findGflow(graph));
    expectFlow(graph, allXY(graph), gflow);
    flow.validateGflow(graph, gflow);
    flow.validatePauliFlow(graph, allXY(graph), gflow);

    const pauli = found(flow.findPauliFlow(graph));
    expectFlow(graph, flow.xyMeasurements(graph), pauli);
    flow.validatePauliFlow(graph, flow.xyMeasurements(graph), pauli);
  });

  it("uses the given measurements", () => {
    // Vertex 0 has edges to the outputs 1 and 2, and is no input.
    const { graph, v } = graphLike(
      [phase(1, 4), phase(0), phase(0)], [[0, 1], [0, 2]], [], [1, 2],
    );
    const u = v[0] as VertexId;
    for (const measurement of ["XY", "XZ", "YZ", "X", "Y", "Z"] as const) {
      const labels = new Map([[u, measurement]]);
      const result = found(flow.findPauliFlow(graph, labels));
      expectFlow(graph, labels, result);
      flow.validatePauliFlow(graph, labels, result);
    }
    const yz = found(flow.findPauliFlow(graph, new Map([[u, "YZ"]])));
    expect(yz.corrections).toEqual(new Map([[u, [u]]]));
    expect(codeOf(() => flow.validatePauliFlow(graph, new Map([[u, "XY"]]), yz))).toBe(
      "InvalidPauliFlow",
    );
  });

  it("applies the limits to the default measurements too", () => {
    // One more spider than the default limit of 128.
    const count = 129;
    const phases = Array.from({ length: count }, () => phase(1, 4));
    const edges = phases.slice(1).map((_, i): [number, number] => [i, i + 1]);
    const { graph } = graphLike(phases, edges, [0], [count - 1]);
    const limits = { maxVertices: count, maxWork: 4e9 };
    expect(codeOf(() => flow.findPauliFlow(graph))).toBe("PauliFlowLimit");
    const result = flow.findPauliFlow(graph, undefined, limits);
    expect(result).toEqual(flow.findPauliFlow(graph, flow.xyMeasurements(graph, limits), limits));
    expectFlow(graph, flow.xyMeasurements(graph, limits), found(result));
    const below = { ...limits, maxVertices: count - 1 };
    expect(codeOf(() => flow.findPauliFlow(graph, undefined, below))).toBe("PauliFlowLimit");
    const options = { ...unchecked, maxVertices: count, maxFlowWork: 4e9, maxWork: 4e9 };
    const pattern = flow.extractPattern(graph, options);
    expect(pattern.measurements.length).toBe(count - 1);
  });

  it("names the vertices without a flow", () => {
    const { graph, v } = graphLike([phase(1, 4), phase(1, 4)], [], [0], [1]);
    expect(flow.findGflow(graph)).toEqual({ found: false, blocked: [v[0]] });
    expect(flow.findPauliFlow(graph)).toEqual({ found: false, blocked: [v[0]] });
    expect(codeOf(() => flow.extractPattern(graph))).toBe("NoPauliFlow");
  });

  it("rejects wrong flows and measurements", () => {
    const { graph, v } = graphLike([phase(0), phase(1, 4), phase(0)], [[0, 1], [1, 2]], [0], [2]);
    const [a, b, c] = v as [VertexId, VertexId, VertexId];
    const right = found(flow.findGflow(graph));
    const wrong: flow.Flow[] = [
      { ...right, layers: [[c], [a], [b]] },
      { ...right, layers: [[c], [b, a]] },
      { ...right, layers: [] },
      { ...right, corrections: new Map([[a, [b]]]) },
      { ...right, corrections: new Map([[a, [c]], [b, [c]]]) },
      { ...right, corrections: new Map([[a, [b]], [b, [a]]]) },
    ];
    for (const bad of wrong) {
      expect(codeOf(() => flow.validateGflow(graph, bad))).toBe("InvalidGFlow");
      expect(codeOf(() => flow.validatePauliFlow(graph, allXY(graph), bad))).toBe(
        "InvalidPauliFlow",
      );
    }
    const twice = { ...right, corrections: new Map([[a, [b, b]], [b, [c]]]) };
    expect(codeOf(() => flow.validateGflow(graph, twice))).toBe("InvalidArgument");
    const unknown = { ...right, layers: [[99n as VertexId]] };
    expect(codeOf(() => flow.validateGflow(graph, unknown))).toBe("UnknownNode");

    const missing = new Map([[a, "XY" as const]]);
    expect(codeOf(() => flow.findPauliFlow(graph, missing))).toBe("InvalidMeasurementLabels");
    const onInput = new Map([[a, "Z" as const], [b, "XY" as const]]);
    expect(codeOf(() => flow.findPauliFlow(graph, onInput))).toBe("InvalidMeasurementLabels");
    const bogus = new Map([[a, "W" as flow.Measurement]]);
    expect(codeOf(() => flow.findPauliFlow(graph, bogus))).toBe("InvalidArgument");
    expect(codeOf(() => flow.findGflow(graph, { maxVertices: 2 }))).toBe("GFlowLimit");
    const limits = { maxWork: 1 };
    expect(codeOf(() => flow.findPauliFlow(graph, allXY(graph), limits))).toBe("PauliFlowLimit");
    const { graph: other } = new Circuit(1).add("x", [0]).toGraph();
    expect(codeOf(() => flow.findGflow(other))).toBe("NotGraphLike");
  });
});

type Complex = [number, number];
const times = ([a, b]: Complex, [c, d]: Complex): Complex => [a * c - b * d, a * d + b * c];
const cis = (p: Phase): Complex => [Math.cos(radians(p)), Math.sin(radians(p))];

/**
 * Carries out the commands of a pattern on a basis state, as its documentation describes them.
 * The state is a list of the qubits that exist, first the most significant, and its amplitudes.
 */
function perform(pattern: MeasurementPattern, column: number, outcomes: boolean[]): Vector {
  const count = pattern.inputs.length;
  let live = Array.from({ length: count }, (_, i) => i);
  let state: Complex[] = Array.from({ length: 2 ** count }, (_, i) => [Number(i === column), 0]);
  const bit = (index: number, qubit: number) => {
    const at = live.indexOf(qubit);
    if (at < 0) throw new Error(`qubit ${qubit} does not exist`);
    return (index >> (live.length - 1 - at)) & 1;
  };
  const mask = (qubit: number) => 1 << (live.length - 1 - live.indexOf(qubit));
  const diagonal = (value: (i: number) => Complex) => {
    state = state.map((x, i) => times(x, value(i)));
  };
  const R = Math.SQRT1_2;
  for (const command of pattern.commands) {
    if (command.type === "prepare") {
      live.push(command.qubit);
      state = state.flatMap(([x, y]) => [[x * R, y * R], [x * R, y * R]] as Complex[]);
    } else if (command.type === "cz") {
      const [a, b] = command.qubits;
      diagonal((i) => [bit(i, a) && bit(i, b) ? -1 : 1, 0]);
    } else if (command.type === "phase") {
      diagonal((i) => (bit(i, command.qubit) ? cis(command.phase) : [1, 0]));
    } else if (command.type === "swap") {
      const [a, b] = command.qubits;
      const both = mask(a) | mask(b);
      state = state.map((x, i) => (bit(i, a) === bit(i, b) ? x : (state[i ^ both] as Complex)));
    } else {
      const step = pattern.measurements[command.measurement] as flow.PatternMeasurement;
      const outcome = outcomes[command.measurement] as boolean;
      const [re, im] = cis(step.angle);
      const bra: Complex = outcome ? [-re, im] : [re, -im];
      const flip = mask(step.qubit);
      const next: Complex[] = [];
      state.forEach(([x, y], i) => {
        if (i & flip) return;
        const [u, v] = times(state[i | flip] as Complex, bra);
        next.push([(x + u) * R, (y + v) * R]);
      });
      live = live.filter((q) => q !== step.qubit);
      state = next;
      if (!outcome) continue;
      for (const { qubit, axis } of step.corrections) {
        const m = mask(qubit);
        const old = state;
        state = old.map((x, i) => {
          const one = Boolean(i & m);
          if (axis === "Z") return one ? [-x[0], -x[1]] : x;
          const [a, b] = old[i ^ m] as Complex;
          if (axis === "X") return [a, b];
          return one ? [-b, a] : [b, -a]; // Y maps 0 to i·1 and 1 to -i·0
        });
      }
      diagonal(() => cis(step.phaseCorrection));
    }
  }
  return Float64Array.from(state.flat());
}

function patternMap(pattern: MeasurementPattern, outcomes: boolean[]): Vector[] {
  const columns = Array.from({ length: 2 ** pattern.inputs.length }, (_, i) => i);
  const map = columns.map((column) => perform(pattern, column, outcomes));
  return scaled(map, pattern.scalar, pattern.factor);
}

describe("measurement patterns", () => {
  it.each(SEEDS)("gives the same map for all outcomes (circuit %i)", (seed) => {
    const graph = reduced(seed, 2, 14, phase(1, 3));
    const map = graphMap(graph);
    const pattern = flow.extractPattern(graph, unchecked);
    const count = pattern.measurements.length;
    const patterns = [0, 2 ** count - 1, 0b1010101010, 0b1100110011, 0b1110001110];
    for (const bits of patterns) {
      const outcomes = Array.from({ length: count }, (_, i) => Boolean((bits >> i) & 1));
      expectSame(patternMap(pattern, outcomes), map);
      const branch = pattern.correctedBranch(outcomes);
      branch.validate();
      expectSame(graphMap(branch), map);
    }
    pattern.dispose();
    expect(graph.snapshot().vertices.length).toBeGreaterThan(0);
  });

  it("leaves the outputs on the remaining qubits in ascending order", () => {
    const circuit = new Circuit(2).add("cx", [0, 1]).add("cx", [1, 0]).add("t", [0]);
    const { graph } = circuit.toGraph();
    simplify.graphLike(graph);
    const pattern = flow.extractPattern(graph);
    // The outputs are elsewhere before the swaps, which move them.
    const place = pattern.outputs.map((id) => pattern.qubits.get(id) as number);
    const swaps = pattern.commands.flatMap((c) => (c.type === "swap" ? [c.qubits] : []));
    expect(swaps.length).toBeGreaterThan(0);
    expect(place).not.toEqual([...place].sort((a, b) => a - b));
    for (const [a, b] of swaps) {
      for (const [i, q] of place.entries()) place[i] = q === a ? b : q === b ? a : q;
    }
    expect(place).toEqual([...place].sort((a, b) => a - b));
    expect(pattern.outputQubits).toEqual(place);
    // `perform` reads the outputs in ascending order.
    const outcomes = pattern.measurements.map(() => true);
    expectSame(patternMap(pattern, outcomes), graphMap(graph));
    pattern.dispose();
  });

  it("covers all kinds of measurements, corrections and commands", () => {
    const kinds = new Set<string>();
    for (const seed of SEEDS) {
      // Without the reduction, vertices with the phases 0, π and ±π/2 stay.
      const { graph } = randomCircuit(seed, 2, 7).toGraph();
      const map = graphMap(graph);
      simplify.graphLike(graph, unchecked);
      const pattern = flow.extractPattern(graph, unchecked);
      const outcomes = pattern.measurements.map((_, i) => (i * seed) % 3 !== 0);
      expectSame(patternMap(pattern, outcomes), map);
      for (const c of pattern.commands) kinds.add(c.type);
      for (const m of pattern.measurements) for (const c of m.corrections) kinds.add(c.axis);
    }
    expect([...kinds].sort()).toEqual(
      ["X", "Y", "Z", "cz", "measure", "phase", "prepare", "swap"],
    );
  });

  it("teleports a phase through a line", () => {
    const { graph, v } = graphLike([phase(1, 4), phase(0)], [[0, 1]], [0], [1]);
    const pattern = flow.extractPattern(graph);
    expect(pattern).toMatchObject({
      inputs: [v[0]],
      outputs: [v[1]],
      qubits: new Map([[v[1], 1], [v[0], 0]]),
      commands: [
        { type: "prepare", qubit: 1 },
        { type: "cz", qubits: [0, 1] },
        { type: "measure", measurement: 0 },
      ],
      measurements: [
        {
          vertex: v[0],
          qubit: 0,
          angle: phase(7, 4),
          corrections: [{ qubit: 1, axis: "X" }],
          phaseCorrection: phase(0),
        },
      ],
      semantics: "exact",
    });
    const map = graphMap(graph);
    expectSame(graphMap(pattern.uncorrectedBranch([false])), map);
    // The outcome 1 leaves an X, which swaps the rows.
    const swapped = map.map(([a, b, c, d]) => Float64Array.from([c, d, a, b] as number[]));
    expectSame(graphMap(pattern.uncorrectedBranch([true])), swapped);
  });

  it("supports diagrams that are not square", () => {
    const { graph } = graphLike(
      [phase(1, 4), phase(1, 3), phase(0), phase(1)], [[0, 1], [0, 2], [1, 3]], [], [2, 3],
    );
    const map = graphMap(graph);
    const pattern = flow.extractPattern(graph, unchecked);
    expect(pattern.measurements.length).toBe(2);
    for (const outcomes of [[false, true], [true, false], [true, true]]) {
      expectSame(patternMap(pattern, outcomes), map);
    }
  });

  it("reports wrong use", () => {
    const { graph } = graphLike([phase(1, 4), phase(0)], [[0, 1]], [0], [1]);
    const pattern = flow.extractPattern(graph);
    expect(codeOf(() => pattern.correctedBranch([]))).toBe("ShapeMismatch");
    expect(codeOf(() => pattern.correctedBranch([1] as unknown as boolean[]))).toBe(
      "InvalidArgument",
    );
    expect(codeOf(() => pattern.correctedBranch([true], { maxVertices: 1 }))).toBe(
      "ConstructionLimit",
    );
    expect(codeOf(() => flow.extractPattern(graph, { maxOperations: 1 }))).toBe("ExtractionLimit");
    expect(codeOf(() => flow.extractPattern(graph, { maxVertices: 1 }))).toBe("ExtractionLimit");
    graph.dispose();
    expect(pattern.correctedBranch([true]).snapshot().outputs.length).toBe(1);
    pattern.dispose();
    pattern.dispose();
    expect(codeOf(() => pattern.correctedBranch([true]))).toBe("Disposed");
    expect(pattern.measurements.length).toBe(1);
  });
});
