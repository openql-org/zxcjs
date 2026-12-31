// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { Circuit, type GateName, init, io } from "../src/node.js";
import { circuitColumn, distance, graphColumn, radians } from "./simulate.js";

interface Reference {
  name: string;
  qubits: number;
  gates: { name: GateName; qubits: number[]; angles: [string, string][] }[];
  columns: number[][];
  quipper?: string;
}

// Committed output of scripts/qiskit-reference.py; the test never regenerates expected values.
const { cases } = JSON.parse(readFileSync(new URL("./fixtures/qiskit.json", import.meta.url), "utf8")) as {
  cases: Reference[];
};

beforeAll(() => init());

describe("matrices computed by Qiskit, including global phase", () => {
  it.each(cases)("$name", (reference) => {
    const circuit = new Circuit(reference.qubits);
    for (const { name, qubits, angles } of reference.gates) {
      circuit.add(name, qubits, angles.map(([n, d]) => ({ numerator: BigInt(n), denominator: BigInt(d) })));
    }
    const circuits = reference.quipper === undefined ? [circuit] : [circuit, io.parseQuipper(
      reference.quipper, { approximateAngles: true },
    )];
    for (const actual of circuits) {
      const { graph, factor } = actual.toGraph();
      try {
        const snapshot = graph.snapshot();
        graph.validate();
        reference.columns.forEach((column, index) => {
          const expected = Float64Array.from(column);
          expect(distance(circuitColumn(actual, index), expected)).toBeLessThan(1e-10);
          expect(distance(graphColumn(snapshot, index, factor), expected)).toBeLessThan(1e-10);
        });
        if (reference.name === "exact_clifford_t") {
          const exact = graph.evaluate();
          const scale = Math.SQRT2 ** Number(factor.sqrt2Power);
          const phase = radians(factor.phase);
          for (let column = 0; column < exact.columns; column += 1) {
            for (let row = 0; row < exact.rows; row += 1) {
              const scalar = exact.data[row * exact.columns + column];
              if (scalar === undefined) throw new Error("missing matrix entry");
              const [a, b, c, d] = scalar.coefficients.map(Number) as [number, number, number, number];
              const re = (a + Math.SQRT1_2 * (b - d)) / 2 ** scalar.exponent;
              const im = (c + Math.SQRT1_2 * (b + d)) / 2 ** scalar.exponent;
              expect(scale * (re * Math.cos(phase) - im * Math.sin(phase)))
                .toBeCloseTo(reference.columns[column]?.[2 * row] as number, 10);
              expect(scale * (re * Math.sin(phase) + im * Math.cos(phase)))
                .toBeCloseTo(reference.columns[column]?.[2 * row + 1] as number, 10);
            }
          }
        }
      } finally {
        graph.dispose();
      }
    }
  });
});
