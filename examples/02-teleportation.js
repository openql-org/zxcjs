// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Quantum teleportation: for each outcome of the two measurements, the corrected protocol is the
// identity on one qubit, times the amplitude 1/2 of that outcome.
import assert from "node:assert/strict";
import { Circuit, init, simplify } from "@zxcjs/zxcjs";
import { matrixText } from "./format.js";

await init();

for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
  // Qubit 0 holds the message. Qubits 1 and 2 start within the circuit and become a Bell pair.
  const circuit = new Circuit(3, { inputs: [0] });
  circuit.add("init", [1]).add("init", [2]).add("h", [1]).add("cx", [1, 2]);
  circuit.add("cx", [0, 1]).add("h", [0]); // the basis of the Bell measurement
  // The outcomes a and b: `term` projects on 0, so an outcome 1 is flipped first.
  if (a) circuit.add("x", [0]);
  if (b) circuit.add("x", [1]);
  circuit.add("term", [0]).add("term", [1]);
  // The corrections
  if (b) circuit.add("x", [2]);
  if (a) circuit.add("z", [2]);

  // The map of the circuit is `factor` times that of the diagram. Put it into the diagram.
  const { graph, factor } = circuit.toGraph();
  graph.multiply(factor);
  const { graph: simplified } = simplify.reduce(graph);
  const matrix = simplified.evaluate();
  const count = (g) => g.snapshot().vertices.length;
  console.log(`outcomes ${a}${b}: from ${count(graph)} to ${count(simplified)} vertices`);
  console.log(matrixText(matrix));

  const half = { coefficients: [1n, 0n, 0n, 0n], exponent: 1 };
  const zero = { coefficients: [0n, 0n, 0n, 0n], exponent: 0 };
  assert.deepEqual(matrix.data, [half, zero, zero, half]);
  graph.dispose();
  simplified.dispose();
}
