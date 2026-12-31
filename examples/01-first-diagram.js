// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Builds the diagram of a T gate, evaluates it exactly and composes it with itself.
import assert from "node:assert/strict";
import { Graph, init, simplify } from "@zxcjs/zxcjs";
import { matrixText } from "./format.js";

await init(); // loads the WebAssembly module; needed once

const t = new Graph();
const input = t.addVertex({ type: "boundary" });
const spider = t.addVertex({ type: "Z", phase: { numerator: 1n, denominator: 4n } });
const output = t.addVertex({ type: "boundary" });
t.addEdge(input, spider);
t.addEdge(spider, output);
t.setBoundaries({ inputs: [input], outputs: [output] });
t.validate();

console.log("T gate, with ω = exp(iπ/4):");
console.log(matrixText(t.evaluate()));

// a.compose(b) applies b first, like the matrix product.
const s = t.compose(t);
const { steps } = simplify.basic(s);
console.log("T · T, after", steps.map(({ rule }) => rule).join(", "));
console.log(matrixText(s.evaluate()));

const [vertex] = s.snapshot().vertices.filter(({ type }) => type === "Z");
assert.deepEqual(vertex?.phase, { numerator: 1n, denominator: 2n }); // T · T = S

// Graphs live in WebAssembly memory, so free them when they are no longer needed.
t.dispose();
s.dispose();
