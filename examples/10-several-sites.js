// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// A computation on qubits at two places: simplifies it at one of them, extracts the circuit to run
// there, and compares the transport costs.
import assert from "node:assert/strict";
import { geometry, Graph, init, optimize, quantitative } from "@zxcjs/zxcjs";
import { circuitText } from "./format.js";

await init();

// Two qubits, one at each site. Three CZ gates between them, with an S gate at each on the second
// qubit; a CZ is a Hadamard edge between two Z spiders. Every CZ needs one transport.
const g = new Graph({ dimension: 2 });
const sites = [g.addSite([0, 0]), g.addSite([10, 0])];
const inputs = sites.map((site) => g.addVertex({ type: "boundary", site }));
let ends = inputs;
for (let k = 0; k < 3; k += 1) {
  const [left, right] = sites.map((site, qubit) =>
    g.addVertex({ type: "Z", site, phase: { numerator: BigInt(qubit), denominator: 2n } }),
  );
  assert(left !== undefined && right !== undefined && sites[1] !== undefined);
  // The Hadamard gate is at the second site, where the transport arrives.
  const h = g.addVertex({ type: "H", site: sites[1] });
  g.addTransport(left, h);
  g.addEdge(h, right);
  g.addEdges([left, right].map((target, i) => ({ source: /** @type {any} */ (ends[i]), target })));
  ends = [left, right];
}
const outputs = sites.map((site) => g.addVertex({ type: "boundary", site }));
g.addEdges(outputs.map((target, i) => ({ source: /** @type {any} */ (ends[i]), target })));
g.setBoundaries({ inputs, outputs });
console.log("cost as given:", geometry.wireCost(g).value);
assert.equal(geometry.wireCost(g).value, 30);

for (const [index, hub] of sites.entries()) {
  const located = geometry.normalizeAt(g, hub);
  located.clifford();
  const { circuit, graph } = located.extract();
  const { semantics, costs } = quantitative.compare(g, graph);
  const { circuit: short } = optimize.local(circuit);
  console.log(
    `at site ${index}: ${circuitText(short)}; cost ${costs.after.value}, linear maps ${semantics.relation}`,
  );
  assert.deepEqual([semantics.relation, costs.after.value], ["equal", 20]);
  graph.dispose();
  located.dispose();
}

// The qubit from the other site travels to the hub and back, instead of once for each CZ.
g.dispose();
