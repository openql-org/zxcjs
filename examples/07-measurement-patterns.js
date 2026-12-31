// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Turns a circuit into a measurement pattern, and checks that every outcome gives the same map.
import assert from "node:assert/strict";
import { Circuit, flow, init, simplify } from "@zxcjs/zxcjs";
import { phaseText } from "./format.js";

await init();

const circuit = new Circuit(2).add("h", [0]).add("t", [0]).add("cx", [0, 1]).add("h", [1]).add("t", [1]).add("h", [1]);
const { graph } = circuit.toGraph();
simplify.graphLike(graph); // the form that flows and patterns need

const search = flow.findGflow(graph);
assert(search.found);
console.log("layers, from the outputs to the first measurements:");
for (const layer of search.flow.layers) console.log("  ", layer.join(", "));

const pattern = flow.extractPattern(graph);
console.log("commands:", pattern.commands.map(({ type }) => type).join(", "));
for (const { qubit, angle, corrections } of pattern.measurements) {
  const after = corrections.map((c) => `${c.axis} on ${c.qubit}`).join(", ") || "none";
  console.log(`measure qubit ${qubit} at ${phaseText(angle)}; corrections after the outcome 1: ${after}`);
}

// With its corrections, the pattern does not depend on the random outcomes.
const expected = graph.evaluate();
const count = pattern.measurements.length;
let differing = 0;
for (let k = 0; k < 2 ** count; k += 1) {
  const outcomes = Array.from({ length: count }, (_, i) => ((k >> i) & 1) === 1);
  const corrected = pattern.correctedBranch(outcomes);
  assert.deepEqual(corrected.evaluate(), expected);
  corrected.dispose();
  // Without the corrections it does.
  const plain = pattern.uncorrectedBranch(outcomes);
  try {
    assert.deepEqual(plain.evaluate(), expected);
  } catch {
    differing += 1;
  }
  plain.dispose();
}
console.log(`all ${2 ** count} outcomes agree; without corrections, ${differing} would differ`);
assert(differing > 0);
pattern.dispose();
graph.dispose();
