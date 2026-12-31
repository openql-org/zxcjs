// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Decides whether circuits are equal, and computes single amplitudes of circuits on many qubits.
import assert from "node:assert/strict";
import { analysis, Circuit, init } from "@zxcjs/zxcjs";
import { phaseText, scalarText } from "./format.js";

await init();

const swap = new Circuit(2).add("swap", [0, 1]);
const cnots = new Circuit(2).add("cx", [0, 1]).add("cx", [1, 0]).add("cx", [0, 1]);
console.log("swap and three CNOTs:", analysis.equivalence(swap, cnots).type);
assert.equal(analysis.equivalence(swap, cnots).type, "equal");

// rz(π/2) and the S gate differ by a global phase, which is not lost.
const half = { numerator: 1n, denominator: 2n };
const result = analysis.equivalence(new Circuit(1).add("rz", [0], [half]), new Circuit(1).add("s", [0]));
assert.equal(result.type, "proportional");
if (result.type === "proportional") {
  const { scalar, factor } = result;
  console.log(
    `rz(π/2) = ${scalarText(scalar)} · √2^${factor.sqrt2Power} · exp(i ${phaseText(factor.phase)}) · S`,
  );
}

const different = analysis.equivalence(new Circuit(1).add("x", [0]), new Circuit(1).add("z", [0]));
console.log("X and Z:", different.type);
assert.equal(different.type, "different");

// A GHZ state of 50 qubits. Its vector has 2^50 entries, but one entry is found at once.
const n = 50;
const ghz = new Circuit(n).add("h", [0]);
for (let i = 1; i < n; i += 1) ghz.add("cx", [i - 1, i]);
const [zeros, ones] = [Array(n).fill(0), Array(n).fill(1)];
const both = analysis.amplitude(ghz, zeros, ones);
console.log(`<1…1|GHZ> = ${scalarText(both.value)}, which is 1/√2`);
assert.deepEqual(both.value, { coefficients: [0n, 1n, 0n, -1n], exponent: 1 });
const mixed = analysis.amplitude(ghz, zeros, [...ones.slice(1), 0]);
console.log(`<1…10|GHZ> = ${scalarText(mixed.value)}`);
assert.deepEqual(mixed.value.coefficients, [0n, 0n, 0n, 0n]);
