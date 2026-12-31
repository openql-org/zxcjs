// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { expect } from "vitest";
import {
  Circuit,
  type ExactScalar,
  type Factor,
  type GateName,
  type GeoZxErrorCode,
  Graph,
  type Phase,
  type VertexId,
} from "../src/node.js";
import { circuitColumn, distance, graphColumn, radians, type Vector } from "./simulate.js";

export const phase = (numerator: number, denominator = 1): Phase => ({
  numerator: BigInt(numerator),
  denominator: BigInt(denominator),
});

export const ONE: ExactScalar = { coefficients: [1n, 0n, 0n, 0n], exponent: 0 };

/** The linear map of a diagram, computed from the definitions and not by geozx. */
export function graphMap(graph: Graph): Vector[] {
  const snapshot = graph.snapshot();
  return Array.from({ length: 2 ** snapshot.inputs.length }, (_, i) => graphColumn(snapshot, i));
}

export function circuitMap(circuit: Circuit): Vector[] {
  return Array.from({ length: 2 ** circuit.qubits }, (_, i) => circuitColumn(circuit, i));
}

export function expectSame(a: Vector[], b: Vector[]): void {
  expect(a.length).toBe(b.length);
  a.forEach((column, i) => expect(distance(column, b[i] as Vector)).toBeLessThan(1e-9));
}

/** The map times (a0 + a1ω + a2ω² + a3ω³) / 2^exponent, where ω = exp(iπ/4), and `factor`. */
export function scaled(map: Vector[], { coefficients, exponent }: ExactScalar, factor: Factor): Vector[] {
  let [re, im] = [0, 0];
  coefficients.forEach((c, k) => {
    re += (Number(c) * Math.cos((k * Math.PI) / 4)) / 2 ** exponent;
    im += (Number(c) * Math.sin((k * Math.PI) / 4)) / 2 ** exponent;
  });
  const size = 2 ** (Number(factor.sqrt2Power) / 2);
  const [c, s] = [size * Math.cos(radians(factor.phase)), size * Math.sin(radians(factor.phase))];
  [re, im] = [re * c - im * s, re * s + im * c];
  return map.map((column) => {
    const result = new Float64Array(column.length);
    for (let i = 0; i < column.length; i += 2) {
      const [x, y] = [column[i] as number, column[i + 1] as number];
      result[i] = x * re - y * im;
      result[i + 1] = x * im + y * re;
    }
    return result;
  });
}

/** A reproducible sequence of integers below `n`. */
export function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
}

const NAMES = [
  "x", "z", "h", "h", "s", "sdg", "t", "tdg", "sx", "sxdg", "p", "cx", "cx", "cx", "cz", "swap",
] as const satisfies GateName[];

export function randomCircuit(seed: number, qubits: number, gates: number, angle = phase(3, 4)): Circuit {
  const next = random(seed);
  const circuit = new Circuit(qubits);
  while (circuit.gates.length < gates) {
    const name = NAMES[next(NAMES.length)] as GateName;
    const a = next(qubits);
    const b = (a + 1 + next(qubits - 1)) % qubits;
    const two = name === "cx" || name === "cz" || name === "swap";
    circuit.add(name, two ? [a, b] : [a], name === "p" ? [angle] : []);
  }
  return circuit;
}

/** A graph-like diagram: spiders with the given phases, H edges, and wires on some spiders. */
export function graphLike(
  phases: Phase[],
  edges: [number, number][],
  inputs: number[],
  outputs: number[],
) {
  const graph = new Graph();
  const v = graph.addVertices(phases.map((p) => ({ type: "Z", phase: p })));
  for (const [a, b] of edges) graph.addEdge(v[a] as VertexId, v[b] as VertexId, "hadamard");
  const wire = (index: number) => {
    const end = graph.addVertex({ type: "boundary" });
    graph.addEdge(end, v[index] as VertexId);
    return end;
  };
  graph.setBoundaries({ inputs: inputs.map(wire), outputs: outputs.map(wire) });
  return { graph, v };
}

/** Runs an action that must fail with the given code. */
export function expectCode(action: () => unknown, code: GeoZxErrorCode): void {
  expect(action).toThrowError(expect.objectContaining({ code }) as Error);
}
