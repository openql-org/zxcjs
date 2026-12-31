// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, it } from "vitest";
import {
  Circuit,
  type Gate,
  type GateName,
  GeoZxError,
  type GeoZxErrorCode,
  Graph,
  init,
  type Phase,
  simplify,
} from "../src/node.js";
import { circuitColumn, distance, graphColumn } from "./simulate.js";

const phase = (numerator: number, denominator = 1): Phase => ({
  numerator: BigInt(numerator),
  denominator: BigInt(denominator),
});

function codeOf(action: () => unknown): GeoZxErrorCode {
  try {
    action();
  } catch (error) {
    if (error instanceof GeoZxError) return error.code;
    throw error;
  }
  throw new Error("expected an error");
}

/** Compares all columns of a circuit and of its diagram, including the factor. */
function expectSameMap(circuit: Circuit): void {
  const { graph, factor } = circuit.toGraph();
  graph.validate();
  const snapshot = graph.snapshot();
  graph.dispose();
  for (let column = 0; column < 2 ** circuit.inputs.length; column += 1) {
    const difference = distance(
      circuitColumn(circuit, column),
      graphColumn(snapshot, column, factor),
    );
    expect(difference).toBeLessThan(1e-9);
  }
}

const GATES: [GateName, qubits: number, angles: number][] = [
  ["id", 1, 0], ["x", 1, 0], ["y", 1, 0], ["z", 1, 0], ["h", 1, 0], ["s", 1, 0], ["sdg", 1, 0],
  ["t", 1, 0], ["tdg", 1, 0], ["sx", 1, 0], ["sxdg", 1, 0],
  ["p", 1, 1], ["rx", 1, 1], ["ry", 1, 1], ["rz", 1, 1], ["u2", 1, 2], ["u3", 1, 3],
  ["cx", 2, 0], ["cy", 2, 0], ["cz", 2, 0], ["ch", 2, 0], ["csx", 2, 0], ["swap", 2, 0],
  ["crx", 2, 1], ["cry", 2, 1], ["crz", 2, 1], ["cu3", 2, 3], ["cu", 2, 4], ["rxx", 2, 1],
  ["rzz", 2, 1], ["cswap", 3, 0],
  ["mcx", 1, 0], ["mcx", 2, 0], ["mcx", 3, 0], ["mcx", 5, 0],
  ["mcp", 1, 1], ["mcp", 2, 1], ["mcp", 3, 1], ["mcp", 4, 1],
];
const ANGLES = [phase(1, 3), phase(-5, 7), phase(9, 4), phase(2, 5)];

beforeAll(() => init());

describe("circuits as diagrams", () => {
  it("limits the vertices of the translated diagram, including boundaries", () => {
    const wire = new Circuit(1);
    expect(codeOf(() => wire.toGraph({ maxVertices: 1 }))).toBe("CircuitLimit");
    const { graph } = wire.toGraph({ maxVertices: 2 });
    expect(graph.snapshot().vertices).toHaveLength(2);
    graph.dispose();
    const controlled = new Circuit(3).add("mcp", [0, 1, 2], [phase(1, 3)]);
    expect(codeOf(() => controlled.toGraph({ maxVertices: 56 }))).toBe("CircuitLimit");
    const translated = controlled.toGraph({ maxVertices: 57 });
    expect(translated.graph.snapshot().vertices).toHaveLength(57);
    translated.graph.dispose();
    expect(controlled.gates).toHaveLength(1);
    for (const maxVertices of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(codeOf(() => wire.toGraph({ maxVertices }))).toBe("InvalidArgument");
    }
  });

  it.each(GATES)("translates %s on %i qubits", (name, qubits, angles) => {
    const order = Array.from({ length: qubits }, (_, i) => i);
    // Both orders, since the roles of the qubits can differ.
    for (const list of [order, [...order].reverse()]) {
      expectSameMap(new Circuit(qubits).add(name, list, ANGLES.slice(0, angles)));
    }
  });

  it("translates sequences of gates", () => {
    // Linear congruential generator with a fixed seed.
    let seed = 20261230;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    for (let round = 0; round < 40; round += 1) {
      const circuit = new Circuit(4);
      for (let i = 0; i < 15; i += 1) {
        const [name, size, angles] = GATES[random(GATES.length)] as (typeof GATES)[number];
        if (size > 4) continue;
        const free = [0, 1, 2, 3];
        const qubits = Array.from({ length: size }, () => free.splice(random(free.length), 1)[0]);
        const list = Array.from({ length: angles }, () => phase(random(33) - 16, 1 + random(12)));
        circuit.add(name, qubits as number[], list);
      }
      expectSameMap(circuit);
    }
  });

  it("agrees with the exact evaluation", () => {
    // Three alternating CNOT gates are a swap.
    const circuit = new Circuit(2).add("cx", [0, 1]).add("cx", [1, 0]).add("cx", [0, 1]);
    const { graph, factor } = circuit.toGraph();
    expect(factor).toEqual({ sqrt2Power: 3n, phase: phase(0) });
    const exact = graph.evaluate({ maxEntries: 2 ** 22, maxWork: 2 ** 28 });
    // The diagram is 1/(2√2) = (ω - ω³)/4 times the swap.
    const one = { coefficients: [0n, 1n, 0n, -1n], exponent: 2 };
    const zero = { coefficients: [0n, 0n, 0n, 0n], exponent: 0 };
    const swap = [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
    expect(exact.data).toEqual(swap.map((x) => (x ? one : zero)));
  });

  it("starts and ends qubits", () => {
    const and = new Circuit(3, { inputs: [2, 0] })
      .add("init", [1])
      .add("mcx", [0, 2, 1])
      .add("h", [2]);
    expect(and.outputs).toEqual([0, 1, 2]);
    expectSameMap(and);
    // The qubit returns to 0, so ending it loses nothing.
    const undone = new Circuit(3, { inputs: [0, 2] })
      .add("init", [1])
      .add("mcx", [0, 2, 1])
      .add("mcx", [0, 2, 1])
      .add("term", [1]);
    expect(undone.outputs).toEqual([0, 2]);
    expectSameMap(undone);
    expect(circuitColumn(undone, 3)[6]).toBeCloseTo(1);
  });

  it("represents empty circuits and crossed wires", () => {
    expectSameMap(new Circuit(0));
    expectSameMap(new Circuit(2));
    expectSameMap(new Circuit(3).add("swap", [0, 2]).add("barrier", []));
  });

  it("keeps angles exact", () => {
    const large = 10n ** 30n;
    const { graph, factor } = new Circuit(1)
      .add("rz", [0], [{ numerator: 2n, denominator: 2n * large }])
      .toGraph();
    const [phases] = [graph.snapshot().vertices.flatMap((v) => (v.phase ? [v.phase] : []))];
    expect(phases).toEqual([{ numerator: 1n, denominator: large }]);
    expect(factor.phase).toEqual({ numerator: 4n * large - 1n, denominator: 2n * large });
  });

  it("survives simplification", () => {
    const circuit = new Circuit(2)
      .add("t", [0])
      .add("h", [0])
      .add("h", [0])
      .add("t", [0])
      .add("cx", [0, 1])
      .add("rx", [1], [phase(1, 5)]);
    const { graph, factor } = circuit.toGraph();
    const before = graph.snapshot().vertices.length;
    expect(simplify.basic(graph, { verification: "notRequested" }).stop).toBe("noMatch");
    const after = graph.snapshot();
    expect(after.vertices.length).toBeLessThan(before);
    for (let column = 0; column < 4; column += 1) {
      expect(
        distance(circuitColumn(circuit, column), graphColumn(after, column, factor)),
      ).toBeLessThan(1e-9);
    }
  });

  it("cancels a pair of CNOT gates", () => {
    const { graph, factor } = new Circuit(2).add("cx", [0, 1]).add("cx", [0, 1]).toGraph();
    expect(simplify.basic(graph).steps.map((s) => s.rule)).toContain("ZX_HOPF");
    const { vertices, edges } = graph.snapshot();
    expect([vertices.length, edges.length]).toEqual([4, 2]); // two wires
    expect(graphColumn(graph.snapshot(), 2, factor)[4]).toBeCloseTo(1);
  });

  it("rejects invalid gates and changes nothing", () => {
    const circuit = new Circuit(2, { inputs: [0] });
    const add = (...gate: [GateName, number[], Phase[]?]) => codeOf(() => circuit.add(...gate));
    expect(add("x", [2])).toBe("InvalidArgument");
    expect(add("x", [0.5])).toBe("InvalidArgument");
    expect(add("cx", [0, 0])).toBe("InvalidArgument");
    expect(add("cx", [0])).toBe("InvalidArgument");
    expect(add("rz", [0])).toBe("InvalidArgument");
    expect(add("x", [0], [phase(1)])).toBe("InvalidArgument");
    expect(add("rz", [0], [0.5 as unknown as Phase])).toBe("InvalidArgument");
    expect(add("rz", [0], [phase(1, 0)])).toBe("ZeroDenominator");
    expect(add("toString" as GateName, [0])).toBe("InvalidArgument");
    expect(add("x", [1])).toBe("InvalidArgument"); // not started
    expect(add("init", [0])).toBe("InvalidArgument"); // already exists
    expect(circuit.gates).toEqual([] satisfies Gate[]);
    expect(codeOf(() => new Circuit(-1))).toBe("InvalidArgument");
  });

  it("translates gates with many controls", () => {
    const { graph } = new Circuit(200).add("mcx", Array.from({ length: 200 }, (_, i) => i)).toGraph();
    graph.validate();
    graph.dispose();
  });

  it("keeps global phases whose common denominator is very large", () => {
    const circuit = new Circuit(1);
    for (let n = 1; n <= 100; n += 1) circuit.add("rz", [0], [phase(1, n)]);
    expectSameMap(circuit);
  });
});

describe("the scalar of small diagrams", () => {
  const value = (g: Graph) => {
    const exact = g.evaluate().data.map(({ coefficients: [a, b, c, d], exponent }) => {
      const [w, scale] = [Math.SQRT1_2, 2 ** exponent];
      const [p, q, r, s] = [a, b, c, d].map(Number) as [number, number, number, number];
      return [(p + w * (q - s)) / scale, (r + w * (q + s)) / scale];
    });
    return exact.flat();
  };
  const numeric = (g: Graph) =>
    Array.from({ length: 2 ** g.snapshot().inputs.length }, (_, column) =>
      graphColumn(g.snapshot(), column),
    );
  /** The exact evaluation is by rows and `graphColumn` by columns. */
  function expectAgreement(g: Graph): number[] {
    const [exact, columns] = [value(g), numeric(g)];
    columns.forEach((column, c) => {
      for (let row = 0; row < column.length / 2; row += 1) {
        const at = 2 * (row * columns.length + c);
        expect(exact[at]).toBeCloseTo(column[2 * row] as number);
        expect(exact[at + 1]).toBeCloseTo(column[2 * row + 1] as number);
      }
    });
    return exact;
  }

  it("counts parallel edges between Z and X", () => {
    const g = new Graph();
    const [z, x] = [g.addVertex({ type: "Z" }), g.addVertex({ type: "X" })];
    // Σ over bits of (±1/√2)^n: 2 without edges, then √2, 2/2 · 2, 2/(2√2)
    for (const expected of [4, Math.SQRT2, 2, Math.SQRT1_2]) {
      expect(expectAgreement(g)[0]).toBeCloseTo(expected);
      g.addEdge(z, x);
    }
  });

  it("evaluates self-loops", () => {
    const g = new Graph();
    const z = g.addVertex({ type: "Z" });
    g.addEdge(z, z);
    expect(expectAgreement(g)[0]).toBeCloseTo(2);
    g.addEdge(z, z, "hadamard"); // 1/√2 - 1/√2
    expect(expectAgreement(g)[0]).toBeCloseTo(0);
  });

  it("adds π for a Hadamard self-loop on a state", () => {
    const g = new Graph();
    const [x, out] = [g.addVertex({ type: "X" }), g.addVertex({ type: "boundary" })];
    g.addEdge(x, out);
    g.setBoundaries({ inputs: [], outputs: [out] });
    expectAgreement(g).forEach((v, i) => expect(v).toBeCloseTo([Math.SQRT2, 0, 0, 0][i] as number));
    g.addEdge(x, x, "hadamard");
    expectAgreement(g).forEach((v, i) => expect(v).toBeCloseTo([0, 0, 1, 0][i] as number));
  });

  it("evaluates a plain and a Hadamard edge in parallel", () => {
    const g = new Graph();
    const [i, x, o] = [
      g.addVertex({ type: "boundary" }),
      g.addVertex({ type: "X" }),
      g.addVertex({ type: "boundary" }),
    ];
    const z = g.addVertex({ type: "Z" });
    g.addEdge(i, x);
    g.addEdge(x, o);
    g.addEdge(x, z);
    g.addEdge(x, z, "hadamard");
    g.setBoundaries({ inputs: [i], outputs: [o] });
    const w = Math.SQRT1_2;
    // Proportional to X.
    expectAgreement(g).forEach((v, k) => expect(v).toBeCloseTo([0, 0, w, 0, w, 0, 0, 0][k] as number));
  });

  it("keeps the value when a spider between parallel edges is removed", () => {
    for (const types of [["plain", "hadamard"], ["hadamard", "hadamard"], ["plain", "plain"]] as const) {
      const g = new Graph();
      const [out, a, b] = [
        g.addVertex({ type: "boundary" }),
        g.addVertex({ type: "Z", phase: phase(1, 4) }),
        g.addVertex({ type: "Z" }),
      ];
      g.addEdge(a, out);
      for (const type of types) g.addEdge(a, b, type);
      g.setBoundaries({ inputs: [], outputs: [out] });
      const before = expectAgreement(g);
      simplify.identity(g);
      expectAgreement(g).forEach((v, i) => expect(v).toBeCloseTo(before[i] as number));
    }
  });
});
