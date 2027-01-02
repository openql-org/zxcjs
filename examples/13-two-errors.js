// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// A bit shared by three places, and how far a tensor near it can lower the ranks across cuts when
// one error is divisible by a power of 2 and another is small.
import assert from "node:assert/strict";
import { Graph, init, spectrum } from "@zxcjs/zxcjs";

await init();

const triangle = [[0, 0], [1, 0], [0.5, Math.sqrt(0.75)]];
const shared = new spectrum.LabelProduct([{ dimension: 2, points: [0, 1, 2] }], triangle);
console.log("a bit shared by the corners of a triangle has the length", shared.weightedLength());
assert(Math.abs(shared.weightedLength() - 1.5) < 1e-12); // half the perimeter
assert.equal(shared.cutRank([true, false, false]), 2);

// It is the tensor of a Z spider with three outputs.
const graph = new Graph();
const spider = graph.addVertex({ type: "Z" });
const outputs = graph.addVertices(triangle.map(() => ({ type: "boundary" })));
for (const output of outputs) graph.addEdge(spider, output);
graph.setBoundaries({ inputs: [], outputs });
const entries = graph.evaluate().data;
const zero = entries.map(() => 0n);
assert.equal(shared.twoErrorBound(entries, zero).retainedRankRatio, 1);
graph.dispose();

// A wire is the matrix [[1, 0], [0, 1]] of rank 2. The matrix [[1, L], [1/L, 1]] has rank 1, and
// differs from it by L, which is divisible by a power of 2, and by 1/L, which is small.
const wire = new spectrum.LabelProduct([{ dimension: 2, points: [0, 1] }], [[0], [1]]);
console.log("log2(L)  lower bound for the rank");
for (const bits of [1, 2, 4, 8, 16, 32]) {
  const large = 2n ** BigInt(bits);
  const bound = wire.twoErrorBound(
    [1n, large, { coefficients: [1n, 0n, 0n, 0n], exponent: bits }, 1n], // the third is 1/L
    [0n, -large, 0n, 0n],
  );
  const rank = 2 * bound.retainedRankRatio;
  console.log(String(bits).padStart(7), "", rank.toFixed(6));
  assert(rank <= 1); // the bound comes close to the true rank, 1
}
