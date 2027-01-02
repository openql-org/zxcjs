// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, it } from "vitest";
import { analysis, Circuit, type ExactScalar, Graph, init, optimize, type Phase, rewrite, simplify, type VertexId } from "../src/node.js";
import {
  circuitMap, expectCode, expectSame, graphMap, ONE, phase, random, randomCircuit, scaled,
} from "./helpers.js";

beforeAll(() => init());

const unchecked = { verification: "notRequested" } as const;
const NO_FACTOR = { sqrt2Power: 0n, phase: phase(0) };
const LEVELS = ["interior", "clifford", "full", "thirdOrder"] as const;

/** The diagram of a circuit, with the factor multiplied in. */
function diagram(circuit: Circuit): Graph {
  const { graph, factor } = circuit.toGraph();
  graph.multiply(factor);
  return graph;
}

function complex({ coefficients, exponent }: ExactScalar): [number, number] {
  let [re, im] = [0, 0];
  coefficients.forEach((c, k) => {
    re += (Number(c) * Math.cos((k * Math.PI) / 4)) / 2 ** exponent;
    im += (Number(c) * Math.sin((k * Math.PI) / 4)) / 2 ** exponent;
  });
  return [re, im];
}

describe("simplify.reduce", () => {
  it.each(LEVELS)("keeps the linear map at the level %s", (level) => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const graph = diagram(randomCircuit(seed, 2 + (seed % 3), 30));
      const map = graphMap(graph);
      const result = simplify.reduce(graph, { level, ...unchecked });
      expectSame(graphMap(result.graph), map);
      expect(result.stop).toBe("noMatch");
      expect(result.nonCliffordAfter).toBeLessThanOrEqual(result.nonCliffordBefore);
      expectSame(graphMap(graph), map);
    }
  });

  it("merges two T gates on the same parity into an S gate", () => {
    const circuit = new Circuit(3).add("cx", [0, 1]).add("t", [1]).add("cx", [0, 1]).add("h", [2]);
    circuit.add("cx", [1, 0]).add("t", [0]).add("cx", [1, 0]);
    const { graph } = circuit.toGraph();
    const counts = LEVELS.map((level) => simplify.reduce(graph, { level }).nonCliffordAfter);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(counts[2]).toBe(0);
  });

  it("reports the steps and stops at the limit", () => {
    const { graph } = randomCircuit(5, 3, 60).toGraph();
    const all = simplify.reduce(graph, unchecked);
    const total = Object.values(all.rules).reduce((sum, n) => sum + n, 0);
    expect(total).toBeGreaterThan(3);
    const some = simplify.reduce(graph, { ...unchecked, maxSteps: 3 });
    expect(some.stop).toBe("stepLimit");
    expect(Object.values(some.rules).reduce((sum, n) => sum + n, 0)).toBe(3);
    expectCode(() => simplify.reduce(graph, { ...unchecked, maxWork: 1 }), "GraphLikeLimit");
    expectCode(() => simplify.reduce(graph, { level: "most" as "full" }), "InvalidArgument");
  });

  it("gives diagrams from which a circuit can be extracted", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const circuit = randomCircuit(seed, 3, 40);
      const { graph, factor } = circuit.toGraph();
      const result = optimize.extract(simplify.reduce(graph, unchecked).graph, unchecked);
      const map = scaled(circuitMap(result.circuit), result.scalar, result.factor);
      expectSame(scaled(map, ONE, factor), circuitMap(circuit));
    }
  });
});

describe("circuits as gates", () => {
  it.each(["basicGates", "local", "teleport"] as const)("%s keeps the linear map", (name) => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const circuit = randomCircuit(seed, 3, 40);
      circuit.add("mcx", [0, 1, 2]).add("crz", [2, 0], [phase(1, 3)]);
      const { circuit: result, factor } = optimize[name](circuit, name === "teleport" ? unchecked : {});
      expectSame(scaled(circuitMap(result), ONE, factor), circuitMap(circuit));
    }
  });

  it("cancels gates through gates that commute with them", () => {
    const circuit = new Circuit(3).add("cx", [0, 1]).add("t", [0]).add("cx", [0, 2]).add("cx", [0, 1]);
    const { circuit: result, after } = optimize.local(circuit);
    expect([after.gates, after.cnots]).toEqual([2, 1]);
    expectSame(circuitMap(result), circuitMap(circuit));
  });

  it("removes a T gate on every parity of four qubits, which is the identity", () => {
    // The phase of a nonzero input is 8 · π/4, since 8 of the 15 parities are odd.
    const circuit = new Circuit(4);
    for (let parity = 1; parity < 16; parity += 1) {
      const [target, ...others] = [0, 1, 2, 3].filter((q) => (parity >> q) & 1) as [number, ...number[]];
      for (const q of others) circuit.add("cx", [q, target]);
      circuit.add("t", [target]);
      for (const q of others) circuit.add("cx", [q, target]);
    }
    expectSame(circuitMap(circuit), circuitMap(new Circuit(4)));
    const report = optimize.reduceT(circuit);
    expect(report).toMatchObject({ nonCliffordBefore: 15, nonCliffordAfter: 0, complete: true, semantics: "exact" });
    expectSame(scaled(circuitMap(report.circuit), ONE, report.factor), circuitMap(circuit));
    const { graph } = circuit.toGraph();
    expect(simplify.reduce(graph, { level: "full", ...unchecked }).nonCliffordAfter).toBe(15);
    const reduced = simplify.reduce(graph, { level: "thirdOrder", ...unchecked });
    expect(reduced.nonCliffordAfter).toBe(0);
    expect(reduced.rules.thirdOrder).toBeGreaterThan(0);
    expect(analysis.equivalence(circuit, new Circuit(4)).type).toBe("equal");
  });

  it("reduceT and pauliRotations keep the linear map", () => {
    let replaced = 0;
    for (let seed = 1; seed <= 25; seed += 1) {
      const circuit = randomCircuit(seed, 3, 60);
      const fewer = optimize.reduceT(circuit);
      expect(fewer.nonCliffordAfter).toBeLessThanOrEqual(fewer.nonCliffordBefore);
      expectSame(scaled(circuitMap(fewer.circuit), ONE, fewer.factor), circuitMap(circuit));
      const rebuilt = optimize.pauliRotations(circuit);
      expect(rebuilt.complete).toBe(true);
      expect(rebuilt.cnotCountAfter).toBeLessThanOrEqual(rebuilt.cnotCountBefore);
      expectSame(scaled(circuitMap(rebuilt.circuit), rebuilt.scalar, rebuilt.factor), circuitMap(circuit));
      if (rebuilt.replaced) replaced += 1;
    }
    expect(replaced).toBeGreaterThan(0);
  });

  it("reports when the work runs out", () => {
    const circuit = randomCircuit(3, 3, 60);
    expect(optimize.reduceT(circuit, { maxWork: 0, ...unchecked })).toMatchObject({
      complete: false, replacedBlocks: 0, semantics: "notRequested",
    });
    expect(optimize.pauliRotations(circuit, { maxWork: 0 })).toMatchObject({ complete: false, replaced: false });
    expectCode(() => optimize.reduceT(circuit, { maxGates: 1 }), "ProgramLimit");
    expectCode(() => optimize.pauliRotations(circuit, { window: -1 }), "InvalidArgument");
  });

  it("uses further qubits for gates with many controls", () => {
    const circuit = new Circuit(5).add("h", [0]).add("mcx", [0, 1, 2, 3, 4]).add("t", [4]);
    expect(optimize.basicGates(circuit)).not.toHaveProperty("tCount");
    const { circuit: result, factor, tCount } = optimize.basicGates(circuit, { ancillas: 2 });
    expect(tCount).toBeGreaterThan(0);
    expect([result.qubits, result.inputs, result.outputs]).toEqual([7, [0, 1, 2, 3, 4], [0, 1, 2, 3, 4]]);
    expectSame(scaled(graphMap(diagram(result)), ONE, factor), circuitMap(circuit));
    expectCode(() => optimize.basicGates(circuit, { ancillas: 1.5 }), "InvalidArgument");
    expectCode(() => optimize.basicGates(circuit, { ancillas: 60 }), "ProgramLimit");
  });

  it("merges phases that are far apart", () => {
    const circuit = new Circuit(2).add("t", [0]).add("cx", [0, 1]).add("h", [1]).add("t", [0]);
    const report = optimize.teleport(circuit);
    expect([report.nonCliffordBefore, report.nonCliffordAfter]).toEqual([2, 0]);
    expect(report.circuit.gates.map(({ name }) => name)).toEqual(["s", "cx", "h"]);
  });

  it("counts gates and layers", () => {
    const circuit = new Circuit(3).add("h", [0]).add("t", [1]).add("cx", [0, 1]).add("t", [2]);
    const { cost, tCount } = optimize.basicGates(circuit);
    expect([cost, tCount]).toEqual([{ gates: 4, cnots: 1, depth: 2 }, 2]);
    expect(optimize.basicGates(circuit.add("p", [0], [phase(1, 3)]))).not.toHaveProperty("tCount");
  });

  it("keeps qubits that start and end within the circuit", () => {
    const circuit = new Circuit(2, { inputs: [0] }).add("t", [0]).add("init", [1]).add("h", [1]);
    circuit.add("cx", [0, 1]).add("t", [0]).add("h", [1]).add("term", [1]);
    for (const { circuit: result, factor } of [
      optimize.teleport(circuit), optimize.local(circuit), optimize.phases(circuit),
      optimize.route(circuit, [[0, 1]]),
    ]) {
      expect([result.inputs, result.outputs]).toEqual([[0], [0]]);
      expectSame(scaled(graphMap(diagram(result)), ONE, factor), graphMap(diagram(circuit)));
    }
    const again = new Circuit(1).add("term", [0]).add("init", [0]);
    expectCode(() => optimize.local(again), "Unsupported");
  });
});

describe("analysis", () => {
  it("compares circuits", () => {
    const wide = randomCircuit(3, 40, 600);
    const { circuit: other, factor } = optimize.teleport(wide, unchecked);
    const result = analysis.equivalence(wide, other);
    if (result.type === "proportional") expect(result.factor).toEqual(factor);
    else expect([result.type, factor]).toEqual(["equal", NO_FACTOR]);
    const [z, rz] = [new Circuit(1).add("z", [0]), new Circuit(1).add("rz", [0], [phase(1)])];
    // rz(π) = -i · z
    expect(analysis.equivalence(rz, z)).toEqual({
      type: "proportional", scalar: ONE, factor: { sqrt2Power: 0n, phase: phase(3, 2) },
    });
    expect(analysis.equivalence(z, new Circuit(1).add("x", [0])).type).toBe("different");
    const t = new Circuit(1).add("t", [0]);
    expect(["different", "undecided"]).toContain(analysis.equivalence(t, new Circuit(1)).type);
    expectCode(() => analysis.equivalence(z, new Circuit(2)), "BoundaryTypeMismatch");
    expectCode(() => analysis.equivalence(z, new Circuit(1).add("term", [0])), "Unsupported");
  });

  it("computes entries of the matrix", () => {
    for (let seed = 1; seed <= 10; seed += 1) {
      const circuit = randomCircuit(seed, 3, 40);
      const map = circuitMap(circuit);
      for (const [column, row] of [[0, 0], [5, 3], [6, 1]] as const) {
        const bits = (k: number) => [(k >> 2) & 1, (k >> 1) & 1, k & 1];
        const { value, terms } = analysis.amplitude(circuit, bits(column), bits(row));
        const [re, im] = complex(value);
        expect(re).toBeCloseTo(map[column]?.[2 * row] as number, 9);
        expect(im).toBeCloseTo(map[column]?.[2 * row + 1] as number, 9);
        expect(terms).toBeGreaterThan(0);
      }
    }
  });

  it("compares diagrams in which qubits start and end", () => {
    const wide = (ancilla: boolean, turns = phase(1, 4)) => {
      const circuit = new Circuit(41, { inputs: Array.from({ length: 40 }, (_, k) => k) });
      for (let k = 1; k < 40; k += 1) circuit.add("cx", [k - 1, k]);
      circuit.add("init", [40]);
      if (ancilla) circuit.add("cx", [39, 40]).add("p", [40], [turns]).add("cx", [39, 40]);
      else circuit.add("p", [39], [turns]);
      return diagram(circuit.add("term", [40]));
    };
    expect(analysis.graphEquivalence(wide(true), wide(false))).toEqual({ type: "equal" });
    expect(analysis.graphEquivalence(wide(true), wide(false, phase(1, 2)))).toEqual({ type: "different" });
    const limited = { maxWork: 1 };
    expectCode(() => analysis.graphEquivalence(wide(true), wide(false), limited), "GraphLikeLimit");
  });

  it("finds the ratio of proportional diagrams", () => {
    const denominators = new Set<bigint>();
    const types = new Set<string>();
    for (let seed = 1; seed <= 60; seed += 1) {
      const next = random(seed);
      // Qubit 2 starts in the state 0 and qubit 1 ends in it.
      const body = randomCircuit(seed, 3, 12, phase(1, 4));
      const circuit = new Circuit(3, { inputs: [0, 1] }).add("init", [2]);
      for (const gate of body.gates) circuit.add(gate.name, gate.qubits, gate.angles);
      const map = diagram(circuit.add("term", [1]));
      // Times (1 + a + b - ab) / √2 for a = exp(ijπ/4) and b = exp(ikπ/4). It is zero for j = 2 and
      // k = 6, and its absolute value is √3 for j = k = 1.
      const [first, second] = [0, 1].map(() => {
        const graph = map.clone();
        const pair = [0, 1].map(() => graph.addVertex({ type: "Z", phase: phase(next(8), 4) }));
        graph.addEdge(...(pair as [VertexId, VertexId]), "hadamard");
        return graph;
      }) as [Graph, Graph];
      const [a, b] = [graphMap(first), graphMap(second)];
      const result = analysis.graphEquivalence(first, second);
      types.add(result.type);
      const zero = [a, b].map((m) => m.every((column) => column.every((x) => Math.abs(x) < 1e-9)));
      if (result.type === "different") expect(zero[0]).not.toBe(zero[1]);
      else if (result.type === "equal") expectSame(a, b);
      else {
        if (result.type !== "proportional") throw new Error(result.type);
        expect(zero).toEqual([false, false]);
        expect(result.denominator % 2n).toBe(1n);
        denominators.add(result.denominator);
        const multiple = scaled(b, result.numerator, result.factor);
        expectSame(a.map((column) => column.map((x) => x * Number(result.denominator))), multiple);
      }
    }
    expect([...types].sort()).toEqual(["different", "equal", "proportional"]);
    expect([...denominators].some((d) => d > 1n)).toBe(true);
  });

  it("does not decide about other phases, and checks the boundaries", () => {
    const phaseGate = (angle: Phase) => new Circuit(1).add("p", [0], [angle]).toGraph().graph;
    const [a, b] = [phaseGate(phase(1, 3)), phaseGate(phase(1, 5))];
    expect(analysis.graphEquivalence(a, b)).toEqual({ type: "undecided" });
    expectCode(() => analysis.graphEquivalence(a, new Graph()), "BoundaryTypeMismatch");
    const plane = new Graph({ dimension: 1 });
    expectCode(() => analysis.graphEquivalence(new Graph(), plane), "SpaceMismatch");
  });

  it("checks bits and limits", () => {
    const circuit = randomCircuit(2, 3, 60);
    expectCode(() => analysis.amplitude(circuit, [0, 0, 2], [0, 0, 0]), "InvalidArgument");
    expectCode(() => analysis.amplitude(circuit, [0, 0], [0, 0, 0]), "BoundaryTypeMismatch");
    const limited = { maxQubits: 2 };
    expectCode(() => analysis.amplitude(circuit, [0, 0, 0], [0, 0, 0], limited), "ProgramLimit");
  });

  it("computes the number of a closed diagram", () => {
    const graph = new Graph();
    // 1 + exp(iπ/4)
    graph.addVertex({ type: "Z", phase: phase(1, 4) });
    const { value } = analysis.closedValue(graph);
    expect(value).toEqual({ coefficients: [1n, 1n, 0n, 0n], exponent: 0 });
  });
});

describe("Graph", () => {
  it("evaluates diagrams with any phases in floating point", () => {
    const circuit = new Circuit(2).add("h", [0]).add("rx", [1], [phase(1, 7)]).add("cx", [0, 1]);
    const { rows, columns, data } = diagram(circuit).evaluateApproximate();
    expect([rows, columns]).toEqual([4, 4]);
    circuitMap(circuit).forEach((column, j) => {
      for (let i = 0; i < 4; i += 1) {
        expect(data[2 * (4 * i + j)]).toBeCloseTo(column[2 * i] as number, 12);
        expect(data[2 * (4 * i + j) + 1]).toBeCloseTo(column[2 * i + 1] as number, 12);
      }
    });
  });

  it("multiplies the linear map by a number", () => {
    const graph = diagram(new Circuit(1).add("h", [0]));
    const map = graphMap(graph);
    const factor = { sqrt2Power: -3n, phase: phase(5, 4) };
    graph.multiply(factor);
    expectSame(graphMap(graph), scaled(map, ONE, factor));
    const bad = { sqrt2Power: 1 as unknown as bigint, phase: phase(0) };
    expectCode(() => graph.multiply(bad), "InvalidArgument");
  });
});

it("simplify.hadamard cancels pairs of H vertices and nothing else", () => {
  for (const count of [2, 3, 4]) {
    const graph = new Graph();
    const ids = graph.addVertices([
      { type: "boundary" }, { type: "Z" }, ...Array.from({ length: count }, () => ({ type: "H" as const })), { type: "boundary" },
    ]);
    graph.addEdges(ids.slice(1).map((target, i) => ({ source: ids[i] as never, target })));
    graph.setBoundaries({ inputs: [ids[0] as never], outputs: [ids.at(-1) as never] });
    const map = graphMap(graph);
    const { steps, stop } = simplify.hadamard(graph);
    expect([steps.map(({ rule }) => rule), stop]).toEqual([Array(count >> 1).fill("ZX_HH"), "noMatch"]);
    const types = graph.snapshot().vertices.map(({ type }) => type).sort();
    expect(types).toEqual([...Array(count % 2).fill("H"), "Z", "boundary", "boundary"]);
    expectSame(graphMap(graph), map);
  }
});

it("rewriting stops when the work of one call runs out", () => {
  // Every self-loop is compared with every site to move the vertex to.
  const graph = new Graph({ dimension: 1 });
  const site = graph.addSite([0]);
  for (let x = 1; x <= 10_000; x += 1) graph.addSite([x]);
  const v = graph.addVertex({ type: "Z", site });
  graph.addEdges(Array.from({ length: 5000 }, () => ({ source: v, target: v, type: "hadamard" as const })));
  const before = graph.snapshot();
  expect(simplify.transport(graph, unchecked)).toEqual({ stop: "workLimit", steps: [] });
  expect(graph.snapshot()).toEqual(before);
  graph.dispose();
});

it("a larger maxWork reaches rules that the default does not", () => {
  // The search looks at a vertex with many edges before it reaches the two X spiders.
  const angle = phase(1, 4);
  const graph = new Graph();
  const hub = graph.addVertex({ type: "Z", phase: angle });
  const leaves = graph.addVertices(Array.from({ length: 8000 }, () => ({ type: "X" as const, phase: angle })));
  graph.addEdges(leaves.map((target) => ({ source: hub, target })));
  const [a, b] = graph.addVertices([{ type: "X", phase: angle }, { type: "X", phase: angle }]);
  graph.addEdge(a as never, b as never);
  for (let call = 0; call < 2; call += 1) {
    expect(simplify.basic(graph, unchecked)).toEqual({ stop: "workLimit", steps: [] });
  }
  const { stop, steps } = simplify.basic(graph, { ...unchecked, maxWork: 1_000_000_000 });
  expect([stop, steps.map(({ rule }) => rule)]).toEqual(["noMatch", ["ZX_X_FUSION"]]);
  graph.dispose();
});

it("single rewrites work where the largest maxWork does not suffice", () => {
  const angle = phase(1, 4);
  const graph = new Graph();
  const hub = graph.addVertex({ type: "Z", phase: angle });
  const leaves = graph.addVertices(Array.from({ length: 60_000 }, () => ({ type: "X" as const, phase: angle })));
  graph.addEdges(leaves.map((target) => ({ source: hub, target })));
  const [a, b] = graph.addVertices([{ type: "X", phase: angle }, { type: "X", phase: angle }]);
  graph.addEdge(a as never, b as never);
  const largest = { ...unchecked, maxWork: 4_294_967_295 };
  expect(simplify.basic(graph, largest)).toEqual({ stop: "workLimit", steps: [] });
  const matches = rewrite.findMatches(graph, "ZX_X_FUSION");
  expect(matches.map(({ vertices }) => vertices)).toEqual([[a, b]]);
  expect(rewrite.apply(graph, matches[0] as never, unchecked).removedVertices).toHaveLength(1);
  graph.dispose();
});

it("maxWork limits rewriting and is separate from the limit of the comparison", () => {
  const { graph } = new Circuit(1).add("h", [0]).add("h", [0]).add("s", [0]).add("s", [0]).toGraph();
  expect(simplify.basic(graph.clone(), { maxWork: 0 })).toEqual({ stop: "workLimit", steps: [] });
  expect(simplify.basic(graph.clone(), { maxWork: 4_294_967_295 }).stop).toBe("noMatch");
  expectCode(() => simplify.basic(graph, { maxWork: 4_294_967_296 }), "InvalidArgument");
  expectCode(() => simplify.basic(graph, { maxWork: -1 }), "InvalidArgument");
  expectCode(() => simplify.basic(graph, { limits: { maxWork: 0 } }), "EvaluationLimit");
});

it("Circuit.toGraph passes on errors other than its limit", () => {
  const circuit = new Circuit(1).add("p", [0], [phase(1)]);
  expectCode(() => circuit.toGraph({ maxVertices: 1 }), "CircuitLimit");
  const huge = { numerator: 1n, denominator: 1n << 200n };
  expectCode(() => new Circuit(1).add("p", [0], [huge]).toGraph(), "ArithmeticOverflow");
});
