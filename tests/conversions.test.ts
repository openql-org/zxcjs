// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Conversions that must keep the linear map and the order of the qubits, or fail: unordered inputs,
// qubits that never exist, extreme angles, and fields that a target does not hold. The expected
// maps come from the definitions of the gates in simulate.ts.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { Circuit, type GateName, Graph, init, io, optimize, type Phase } from "../src/node.js";
import { circuitMap, expectCode, expectSame, phase } from "./helpers.js";

beforeAll(() => init());

describe("inputs that are not given in ascending order", () => {
  it("are kept in ascending order", () => {
    expect(new Circuit(3, { inputs: [2, 0] }).inputs).toEqual([0, 2]);
  });

  it("do not permute the qubits of a written file", () => {
    const text = ".v a b\n.i b a\n.o a b\nBEGIN\ntof a b\nEND\n";
    const circuit = io.parseQc(text, { zeroAncillas: true });
    const expected = circuitMap(new Circuit(2).add("cx", [0, 1]));
    expectSame(circuitMap(circuit), expected);
    expectSame(circuitMap(io.parseQuipper(io.writeQuipper(circuit))), expected);
  });
});

describe("qubits that never exist", () => {
  const limits = { verification: "notRequested" } as const;

  it("can carry a routed CNOT, starting and ending in the state 0", () => {
    const circuit = new Circuit(3, { inputs: [0, 2] }).add("cx", [0, 2]);
    for (const directed of [false, true]) {
      const { circuit: routed } = optimize.route(circuit, [[0, 1], [1, 2]], { directed, ...limits });
      expect([routed.inputs, routed.outputs]).toEqual([[0, 2], [0, 2]]);
      expectSame(circuitMap(routed), circuitMap(circuit));
    }
  });

  it("can help gates with many controls", () => {
    const circuit = new Circuit(5, { inputs: [0, 1, 2, 3] }).add("mcx", [0, 1, 2, 3]);
    const { circuit: basic } = optimize.basicGates(circuit, { ancillas: 0 });
    expect([basic.inputs, basic.outputs]).toEqual([[0, 1, 2, 3], [0, 1, 2, 3]]);
    expectSame(circuitMap(basic), circuitMap(circuit));
  });

  it("stay unused when no gate needs them", () => {
    const circuit = new Circuit(3, { inputs: [0, 2] }).add("t", [0]).add("t", [0]);
    expect(optimize.local(circuit).circuit.gates.map(({ name }) => name)).toEqual(["s"]);
  });
});

it("routes on more qubits than the default of the core when maxQubits allows it", () => {
  const circuit = new Circuit(1100).add("cx", [0, 1]);
  const options = { maxQubits: 2000, verification: "notRequested" } as const;
  expect(optimize.route(circuit, [[0, 1]], options).swaps).toBe(0);
  expectCode(() => optimize.route(circuit, [[0, 1]], { ...options, maxQubits: 1000 }), "ProgramLimit");
});

describe("phases in formats with named gates", () => {
  const eighths = [1, 2, 3, 4, 5, 6, 7, 8, 9, -1, -3].map((n) => phase(n, 4));
  const gates: [GateName, Phase[]][] = [["sx", []], ["sxdg", []]];
  for (const angle of eighths) gates.push(["p", [angle]], ["mcp", [angle]]);

  it.each([
    [".qc", (c: Circuit) => io.parseQc(io.writeQc(c))],
    ["Quipper", (c: Circuit) => io.parseQuipper(io.writeQuipper(c))],
  ] as const)("keep every multiple of π/4 on a qubit: %s", (_, copy) => {
    for (const [name, angles] of gates) {
      const circuit = new Circuit(1).add(name, [0], angles);
      expectSame(circuitMap(copy(circuit)), circuitMap(circuit));
    }
  });

  it("keep controlled phases, or fail", () => {
    for (const angle of eighths) {
      const circuit = new Circuit(2).add("mcp", [0, 1], [angle]);
      expectSame(circuitMap(io.parseQuipper(io.writeQuipper(circuit))), circuitMap(circuit));
    }
    expectCode(() => io.writeQc(new Circuit(2).add("mcp", [0, 1], [phase(1, 2)])), "Unsupported");
    expectCode(() => io.writeQc(new Circuit(1).add("p", [0], [phase(1, 3)])), "Unsupported");
  });
});

it("rounds rotations by very large or finely divided angles", () => {
  const huge = 10n ** 400n;
  const angles: [Phase, number][] = [
    [{ numerator: huge + 1n, denominator: huge }, 1],
    [{ numerator: 4n * 10n ** 20n + 1n, denominator: 4n }, 1 / 4],
    [{ numerator: -(4n * 10n ** 20n) - 1n, denominator: 4n }, -1 / 4],
    [{ numerator: 5n, denominator: 1n }, 1],
    [{ numerator: 2n, denominator: 1n }, 2], // rz(2π) is -1, so angles count modulo 4π
    [{ numerator: 1n, denominator: 10n ** 30n }, 1e-30],
  ];
  for (const [angle, multiple] of angles) {
    const text = io.writeQuipper(new Circuit(1).add("rz", [0], [angle]), { approximateAngles: true });
    const written = Number(/%Z\)",([^\]]+)\]/.exec(text)?.[1]);
    expect(written / (Math.PI / 2) / multiple).toBeCloseTo(1, 14);
  }
});

describe("older JSON diagrams", () => {
  const file = (extra: object) =>
    JSON.stringify({
      wire_vertices: {}, undir_edges: {},
      node_vertices: { a: { annotation: { coord: [0, 0] } }, b: { annotation: { coord: [1, 0] } } },
      ...extra,
    });

  it("give their scalar when they have one", () => {
    const expected = { sqrt2Power: 4n, phase: { numerator: 1n, denominator: 4n } };
    const scalar = { power2: 4, phase: "1/4" };
    expect(io.parseGraph(file({ scalar })).factor).toEqual(expected);
    expect(io.parseGraph(file({ scalar: JSON.stringify(scalar) })).factor).toEqual(expected);
    expectCode(() => io.parseGraph(file({ scalar: { is_unknown: true } })), "Unsupported");
  });

  it("are not read without their directed edges", () => {
    const edge = { e: { src: "a", tgt: "b" } };
    expectCode(() => io.parseGraph(file({ dir_edges: edge })), "Unsupported");
    expect(io.parseGraph(file({ dir_edges: {} })).graph.snapshot().edges).toEqual([]);
  });
});

describe("the layout of a new vertex", () => {
  it("is kept, also in a copy made from a snapshot", () => {
    const g = new Graph();
    g.addVertex({ type: "Z", layout: { x: 1, y: -2 } });
    g.addVertices([{ type: "X" }, { type: "H", layout: { x: 0.5, y: 0 } }]);
    const layouts = (graph: Graph) => graph.snapshot().vertices.map(({ layout }) => layout);
    expect(layouts(g)).toEqual([{ x: 1, y: -2 }, undefined, { x: 0.5, y: 0 }]);
    const copy = new Graph();
    copy.addVertices(g.snapshot().vertices);
    expect(layouts(copy)).toEqual(layouts(g));
  });

  it("adds no vertex when it is not finite", () => {
    const g = new Graph();
    const bad = { type: "Z", layout: { x: 0, y: Number.NaN } } as const;
    expectCode(() => g.addVertex(bad), "NonFiniteCoordinate");
    expectCode(() => g.addVertices([{ type: "Z" }, bad]), "NonFiniteCoordinate");
    expect(g.snapshot().vertices).toEqual([]);
  });
});

describe("assignments of measurements in OpenQASM 3", () => {
  const read = (body: string, version = 3) => {
    const [head, qubits] = version === 3
      ? ['OPENQASM 3; include "stdgates.inc";', "qubit[2] q; bit[2] c;"]
      : ['OPENQASM 2.0; include "qelib1.inc";', "qreg q[2]; creg c[2];"];
    return io.parseQasm(`${head} ${qubits} h q[0]; ${body}`, { ignoreFinalMeasurements: true });
  };

  it("are left out at the end like other measurements", () => {
    for (const body of ["c = measure q;", "c[0] = measure q[0]; c[1] = measure q[1];"]) {
      expect(read(body).gates.map(({ name }) => name)).toEqual(["h"]);
    }
    expectCode(() => read("c[0] = measure q[0]; x q[0];"), "Unsupported");
    const strict = 'OPENQASM 3; qubit q; bit c; c = measure q;';
    expect(() => io.parseQasm(strict)).toThrow("set ignoreFinalMeasurements");
  });

  it("are checked", () => {
    expectCode(() => read("c[2] = measure q[0];"), "ParseError");
    expectCode(() => read("c[0] = measure q;"), "ParseError");
    expectCode(() => read("c[0] = 1;"), "Unsupported");
    expectCode(() => read("c = measure q;", 2), "Unsupported");
  });
});

it("initializes from a file URL in Node.js", async () => {
  const location = new URL("../src/backend/wasm/geozx_wasm_bg.wasm", import.meta.url);
  expect(readFileSync(location).length).toBeGreaterThan(0);
  const { vi } = await import("vitest");
  for (const source of [location, location.href]) {
    vi.resetModules();
    const fresh = await import("../src/node.js");
    await fresh.init(source);
    expect(new fresh.Graph().snapshot().vertices).toEqual([]);
  }
});
