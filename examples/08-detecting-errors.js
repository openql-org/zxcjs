// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Finds with Pauli webs which errors a repeated parity measurement detects.
import assert from "node:assert/strict";
import { flow, Graph, init } from "@zxcjs/zxcjs";

await init();

// Two qubits whose parity Z⊗Z is measured twice, with the outcome 0 both times. A measurement is
// a Z spider on each wire, joined to an X spider.
const g = new Graph();
const inputs = g.addVertices([{ type: "boundary" }, { type: "boundary" }]);
const outputs = g.addVertices([{ type: "boundary" }, { type: "boundary" }]);
g.setBoundaries({ inputs, outputs });

/** @type {import("@zxcjs/zxcjs").EdgeId[][]} */
const wires = [];
let ends = inputs;
for (let round = 0; round < 2; round += 1) {
  const parity = g.addVertex({ type: "X" });
  const spiders = ends.map(() => g.addVertex({ type: "Z" }));
  wires.push(g.addEdges(spiders.map((target, i) => ({ source: /** @type {any} */ (ends[i]), target }))));
  g.addEdges(spiders.map((source) => ({ source, target: parity })));
  ends = spiders;
}
g.addEdges(ends.map((source, i) => ({ source, target: /** @type {any} */ (outputs[i]) })));

const { stabilizers, regions } = flow.pauliWebs(g);
console.log("stabilizers, as operators on outputs ⊗ inputs that do not change the diagram:");
for (const { boundary } of stabilizers) {
  console.log(`   ${boundary.outputs.join("")} ⊗ ${boundary.inputs.join("")}, times i^${boundary.phase}`);
}
console.log("detecting regions:", regions.length);
assert.equal(regions.length, 1);

// An error on the first wire between the two rounds
const between = wires[1]?.[0];
assert(between !== undefined);
const flip = flow.propagate(g, [{ edge: between, axis: "X" }]);
console.log("X error between the rounds: regions that detect it:", flip.syndrome);
assert.deepEqual(flip.syndrome, [0]);

const phase = flow.propagate(g, [{ edge: between, axis: "Z" }]);
console.log("Z error: detected by", phase.syndrome, "and equal to", phase.boundary);
assert.deepEqual(phase.syndrome, []);

// An X error before both rounds changes both outcomes alike, so comparing them does not show it.
const before = wires[0]?.[0];
assert(before !== undefined);
const early = flow.propagate(g, [{ edge: before, axis: "X" }]);
console.log("X error before the first round: detected by", early.syndrome, "and equal to", early.boundary);
assert.deepEqual(early.syndrome, []);
g.dispose();
