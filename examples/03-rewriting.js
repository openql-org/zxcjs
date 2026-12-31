// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Proves with rewrite rules that two CNOTs cancel, and shows the record of each step.
import assert from "node:assert/strict";
import { Circuit, GeoZxError, init, rewrite, simplify } from "@zxcjs/zxcjs";

await init();

const { graph } = new Circuit(2).add("cx", [0, 1]).add("cx", [0, 1]).toGraph();
const original = graph.clone();

// Matches can be found and applied one at a time.
const matches = rewrite.findMatches(graph, "ZX_Z_FUSION");
const [match] = matches;
assert(match);
console.log("Z spiders that can be fused:", matches.map(({ vertices }) => vertices.join("+")));
rewrite.apply(graph, match);

// A match holds for the graph in which it was found.
assert.throws(
  () => rewrite.apply(graph, match),
  (error) => error instanceof GeoZxError && error.code === "StaleRewriteMatch",
);

// All ordinary rules, until none applies. The Hopf rule removes the pair of edges.
const { steps, stop } = simplify.basic(graph);
for (const { rule, removedVertices, removedEdges, semantics } of steps) {
  console.log(
    `${rule}: vertices -${removedVertices.length}, edges -${removedEdges.length}, checked: ${semantics}`,
  );
}
console.log("stopped with", stop);

// Each step was compared exactly, so the matrices are equal, including the scalar.
assert.deepEqual(graph.evaluate(), original.evaluate());
const { vertices, edges } = graph.snapshot();
console.log(`left: ${vertices.length} vertices, ${edges.length} edges`);
assert.deepEqual([vertices.length, edges.length], [4, 2]); // two wires
graph.dispose();
original.dispose();
