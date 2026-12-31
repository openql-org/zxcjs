// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Circuit, Graph, init, io, optimize, simplify } from "../src/node.js";
import { circuitMap, expectCode, expectSame, graphMap, ONE, phase, randomCircuit, scaled } from "./helpers.js";

beforeAll(() => init());

/** One of each gate that the format can hold. */
function common(): Circuit {
  const c = new Circuit(5);
  for (const name of ["x", "y", "z", "h", "s", "sdg", "t", "tdg"] as const) c.add(name, [0]);
  c.add("h", [1]).add("h", [2]).add("cx", [0, 1]).add("cz", [1, 2]).add("swap", [0, 2]);
  c.add("mcx", [0]).add("mcx", [0, 1]).add("mcx", [0, 1, 2]).add("mcx", [0, 1, 2, 3]);
  return c.add("mcp", [0, 1, 2], [phase(1)]).add("cswap", [0, 1, 2]);
}

describe("writeQasm", () => {
  it("writes every gate that the reader understands", () => {
    const a = phase(-3, 7);
    const c = common().add("id", [0]).add("sx", [0]).add("sxdg", [1]).add("p", [0], [a]);
    c.add("rx", [0], [a]).add("ry", [1], [phase(2)]).add("rz", [2], [phase(0)]);
    c.add("u2", [0], [a, phase(1)]).add("u3", [1], [a, phase(1, 3), phase(-1)]);
    c.add("cy", [0, 1]).add("ch", [1, 0]).add("csx", [0, 2]).add("crx", [0, 1], [a]);
    c.add("cry", [2, 1], [a]).add("crz", [0, 1], [a]).add("cu3", [0, 1], [a, a, a]);
    c.add("cu", [1, 0], [a, a, a, a]).add("rxx", [0, 1], [a]).add("rzz", [1, 2], [a]);
    c.add("mcx", [0, 1, 2, 3, 4]).add("mcp", [0], [a]).add("mcp", [0, 1], [a]).add("barrier", [0, 1]);
    const text = io.writeQasm(c);
    const read = io.parseQasm(text);
    expectSame(circuitMap(read), circuitMap(c));
    expect(io.writeQasm(read)).toBe(text);
  });

  it("writes exact angles", () => {
    const c = new Circuit(1).add("p", [0], [phase(-3, 7)]).add("p", [0], [phase(1)]);
    expect(io.writeQasm(c).split("\n").slice(2)).toEqual([
      "qreg q[1];", "p(-3*pi/7) q[0];", "p(pi) q[0];", "",
    ]);
  });

  it("rejects what the format cannot hold", () => {
    const third = [phase(1, 3)];
    expectCode(() => io.writeQasm(new Circuit(3).add("mcp", [0, 1, 2], third)), "Unsupported");
    expectCode(() => io.writeQasm(new Circuit(6).add("mcx", [0, 1, 2, 3, 4, 5])), "Unsupported");
    expectCode(() => io.writeQasm(new Circuit(1).add("term", [0])), "Unsupported");
    expect(io.parseQasm(io.writeQasm(new Circuit(0))).qubits).toBe(0);
  });
});

describe("writeQc", () => {
  it("writes gates without angles", () => {
    const read = io.parseQc(io.writeQc(common()));
    expectSame(circuitMap(read), circuitMap(common()));
    expect(io.parseQc(io.writeQc(new Circuit(3))).qubits).toBe(3);
  });

  it("rejects what the format cannot hold", () => {
    expectCode(() => io.writeQc(new Circuit(1).add("rz", [0], [phase(1, 4)])), "Unsupported");
    expectCode(() => io.writeQc(new Circuit(1, { inputs: [] }).add("init", [0])), "Unsupported");
  });
});

describe("writeQuipper", () => {
  it("writes gates, phases, rotations and ancillas", () => {
    const c = common().add("sx", [0]).add("sxdg", [1]).add("ch", [0, 1]).add("cy", [1, 2]);
    for (let k = 0; k < 8; k += 1) if (k !== 3 && k !== 5) c.add("mcp", [0, 1], [phase(k, 4)]);
    c.add("p", [2], [phase(-1, 4)]);
    expectSame(circuitMap(io.parseQuipper(io.writeQuipper(c))), circuitMap(c));
    c.add("rx", [0], [phase(1, 3)]).add("crz", [0, 1], [phase(-2, 5)]);
    const read = io.parseQuipper(io.writeQuipper(c, { approximateAngles: true }), { approximateAngles: true });
    expectSame(circuitMap(read), circuitMap(c));
    expectCode(() => io.writeQuipper(c), "InexactAngle");
    const ancilla = new Circuit(2, { inputs: [0] }).add("init", [1]).add("cx", [0, 1]).add("term", [1]);
    const { inputs, outputs, gates } = io.parseQuipper(io.writeQuipper(ancilla));
    expect([inputs, outputs, gates.map(({ name }) => name)]).toEqual([[0], [0], ["init", "cx", "term"]]);
    expectCode(() => io.writeQuipper(new Circuit(1).add("p", [0], [phase(3, 8)])), "Unsupported");
  });
});

describe("writeGraph", () => {
  it("writes diagrams with their scalar", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const circuit = randomCircuit(seed, 3, 25);
      const { graph, factor } = circuit.toGraph();
      const read = io.parseGraph(io.writeGraph(graph, factor));
      expectSame(scaled(graphMap(read.graph), ONE, read.factor), circuitMap(circuit));
      // The scalars of simplified diagrams have more forms.
      const { graph: small } = simplify.reduce(graph, { verification: "notRequested" });
      const again = io.parseGraph(io.writeGraph(small, factor));
      expectSame(scaled(graphMap(again.graph), ONE, again.factor), circuitMap(circuit));
    }
  });

  it("writes positions, H vertices and identities", () => {
    const graph = new Graph();
    const [i, h, x, id, o] = graph.addVertices([
      { type: "boundary" }, { type: "H" }, { type: "X", phase: phase(3, 4) }, { type: "identity" },
      { type: "boundary" },
    ]) as [never, never, never, never, never];
    graph.addEdge(i, h, "hadamard");
    graph.addEdge(h, x);
    graph.addEdge(x, id);
    graph.addEdge(id, o);
    graph.setBoundaries({ inputs: [i], outputs: [o] });
    [i, h, x, id, o].forEach((v, k) => graph.setLayout(v, { x: k, y: -1 }));
    const text = io.writeGraph(graph);
    expect(JSON.parse(text).vertices[2]).toEqual({ id: 2, t: 2, pos: [2, -1], phase: "3π/4" });
    expectSame(graphMap(io.parseGraph(text).graph), graphMap(graph));
  });

  it("rejects what the format cannot hold", () => {
    const graph = new Graph();
    const [a, b] = graph.addVertices([{ type: "Z" }, { type: "X" }]) as [never, never];
    graph.addEdge(a, b);
    graph.addEdge(a, b);
    expectCode(() => io.writeGraph(graph), "Unsupported");
    const closed = new Graph();
    closed.addVertices([{ type: "Z", phase: phase(1, 4) }, { type: "Z" }]);
    const { graph: number } = simplify.reduce(closed);
    expect(io.parseGraph(io.writeGraph(number))).toBeDefined();
  });
});

it("writes optimized circuits", () => {
  const circuit = randomCircuit(9, 4, 80);
  const { circuit: small, factor } = optimize.teleport(circuit, { verification: "notRequested" });
  const read = io.parseQasm(io.writeQasm(small));
  expectSame(scaled(circuitMap(read), ONE, factor), circuitMap(circuit));
});

describe("gates and diagrams at the edge of the formats", () => {
  it("writes barriers and gates without effect", () => {
    const circuit = new Circuit(2).add("barrier", []).add("id", [0]).add("barrier", [0, 1]).add("x", [1]);
    expect(io.writeQasm(circuit).split("\n").slice(3, -1)).toEqual([
      "barrier q;", "id q[0];", "barrier q[0], q[1];", "x q[1];",
    ]);
    expectSame(circuitMap(io.parseQasm(io.writeQasm(circuit))), circuitMap(circuit));
    for (const read of [io.parseQc(io.writeQc(circuit)), io.parseQuipper(io.writeQuipper(circuit))]) {
      expect(read.gates.map(({ name, qubits }) => [name, qubits])).toEqual([["x", [1]]]);
    }
  });

  it("writes phases in Quipper by their value modulo 2π", () => {
    for (let k = -9; k <= 9; k += 1) {
      const circuit = new Circuit(2).add("p", [0], [phase(k, 4)]).add("mcp", [0, 1], [phase(k, 4)]);
      expectSame(circuitMap(io.parseQuipper(io.writeQuipper(circuit))), circuitMap(circuit));
    }
    expectCode(() => io.writeQuipper(new Circuit(1).add("p", [0], [phase(1, 3)])), "Unsupported");
  });

  it("rejects gates that Quipper does not have", () => {
    expectCode(() => io.writeQuipper(new Circuit(2).add("csx", [0, 1])), "Unsupported");
    expectCode(() => io.writeQuipper(new Circuit(2).add("rzz", [0, 1], [phase(1, 2)])), "Unsupported");
    expect(io.writeQuipper(new Circuit(0))).toBe("Inputs: none\nOutputs: none\n");
  });

  it("rejects scalars, powers and edges that JSON diagrams do not have", () => {
    /** The product of the numbers 1 + exp(iπ·k/4), as the scalar of a diagram without vertices. */
    const number = (...quarters: number[]) => {
      const graph = new Graph();
      graph.addVertices(quarters.map((k) => ({ type: "Z" as const, phase: phase(k, 4) })));
      const result = simplify.reduce(graph).graph;
      expect(result.snapshot().vertices).toEqual([]);
      return result;
    };
    for (const quarters of [[], [0], [2], [6], [0, 2]]) {
      const graph = number(...quarters);
      const read = io.parseGraph(io.writeGraph(graph));
      expectSame(scaled(graphMap(read.graph), ONE, read.factor), graphMap(graph));
    }
    expectCode(() => io.writeGraph(number(4)), "Unsupported"); // the number 0
    // 3, 1 + ω and 1 + ω + ω² are not powers of √2 times a phase.
    for (const coefficients of [[3n, 0n, 0n, 0n], [1n, 1n, 0n, 0n], [1n, 1n, 1n, 0n]] as const) {
      const graph = number();
      const snapshot = { ...graph.snapshot(), scalar: { coefficients, exponent: 0 } };
      vi.spyOn(graph, "snapshot").mockReturnValue(snapshot);
      expectCode(() => io.writeGraph(graph), "Unsupported");
    }
    const large = number();
    large.multiply({ sqrt2Power: 2n ** 60n, phase: phase(0) });
    expectCode(() => io.writeGraph(large), "Unsupported");

    const moved = new Graph({ dimension: 1 });
    const [a, b] = [0, 1].map((x) => moved.addVertex({ type: "Z", site: moved.addSite([x]) }));
    moved.addTransport(a as never, b as never);
    expectCode(() => io.writeGraph(moved), "Unsupported");
  });
});
