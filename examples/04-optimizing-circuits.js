// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Lowers the number of T gates and CNOTs of a circuit, and checks the result.
import assert from "node:assert/strict";
import { analysis, Circuit, init, optimize, simplify } from "@zxcjs/zxcjs";
import { circuitText } from "./format.js";

await init();

// A CCZ gate on each three of four qubits: `mcp` with the phase π
const circuit = new Circuit(4);
const pi = { numerator: 1n, denominator: 1n };
for (const qubits of [[0, 1, 2], [1, 2, 3], [0, 1, 3], [0, 2, 3]]) circuit.add("mcp", qubits, [pi]);

/** @param {string} name @param {Circuit} result */
function report(name, result) {
  const { cost, tCount } = optimize.basicGates(result);
  const relation = analysis.equivalence(circuit, result).type;
  console.log(`${name.padEnd(16)} T ${tCount}  CNOT ${cost.cnots}  depth ${cost.depth}  (${relation})`);
  assert(relation === "equal" || relation === "proportional");
  return tCount ?? Infinity;
}

const before = report("original", circuit);

// Merge phases across the circuit, then lower the T count within blocks, then cancel gates.
const { circuit: teleported } = optimize.teleport(circuit);
const merged = report("teleport", teleported);
const { circuit: reduced } = optimize.reduceT(teleported);
const lowered = report("reduceT", reduced);
assert(merged < before && lowered < merged);
const { circuit: small } = optimize.local(reduced);
report("local", small);

// Another way: simplify the diagram as a whole, and extract a circuit from it.
const { graph } = circuit.toGraph();
const simplified = simplify.reduce(graph, { verification: "notRequested" });
const { circuit: extracted } = optimize.extract(simplified.graph, { verification: "notRequested" });
report("extract", extracted);
report("extract + local", optimize.local(extracted).circuit);
graph.dispose();
simplified.graph.dispose();

console.log("\n" + circuitText(small));
