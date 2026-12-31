// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Entanglement of states whose qubits have positions: exact ranks across cuts, and their integral
// over all lines that cut the plane.
import assert from "node:assert/strict";
import { init, spectrum } from "@zxcjs/zxcjs";

await init();

const square = [[0, 0], [1, 0], [1, 1], [0, 1]];

// |0000⟩ + |1111⟩
const ghz = spectrum.cssState([[1, 1, 1, 1]], square);
// The cluster state along the sides of the square: a CZ joins neighbors.
const ring = spectrum.graphState([[0, 1, 0, 1], [1, 0, 1, 0], [0, 1, 0, 1], [1, 0, 1, 0]], square);
// Bell pairs along two opposite sides, and along the diagonals
const sides = spectrum.graphState([[0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 1], [0, 0, 1, 0]], square);
const diagonals = spectrum.graphState([[0, 0, 1, 0], [0, 0, 0, 1], [1, 0, 0, 0], [0, 1, 0, 0]], square);

const states = { ghz, ring, sides, diagonals };
for (const [name, state] of Object.entries(states)) {
  const left = state.log2CutRank([true, false, false, true]); // between left and right
  const estimate = state.estimate();
  console.log(`${name.padEnd(10)} rank 2^${left} between left and right; ${estimate.value.toFixed(4)} by ${estimate.method}`);
}

assert.equal(ghz.log2CutRank([true, false, false, true]), 1);
assert.equal(sides.log2CutRank([true, false, false, true]), 2);

// A cut separates a Bell pair in proportion to its length, so the integral is the total length.
const near = (a, b) => assert(Math.abs(a - b) < 1e-3, `${a} is not near ${b}`);
near(sides.estimate().value, 2);
near(diagonals.estimate().value, 2 * Math.SQRT2);
// A line cuts the GHZ state when it meets the square: half the perimeter.
near(ghz.estimate().value, 2);

for (const state of Object.values(states)) state.dispose();
