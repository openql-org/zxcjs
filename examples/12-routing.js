// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Runs a circuit on a device in which only some pairs of qubits can interact.
import assert from "node:assert/strict";
import { analysis, Circuit, init, optimize } from "@zxcjs/zxcjs";

await init();

const circuit = new Circuit(4).add("h", [0]).add("cx", [0, 3]).add("t", [3]).add("cx", [1, 2]).add("cx", [0, 2]);

/** @type {[number, number][]} */
const line = [[0, 1], [1, 2], [2, 3]];
/** @type {[number, number][]} */
const ring = [...line, [3, 0]];

for (const [name, couplings] of Object.entries({ line, ring })) {
  for (const directed of [false, true]) {
    const routed = optimize.route(circuit, couplings, { directed });
    console.log(
      `${name}${directed ? ", directed" : ""}: ${routed.swaps} swaps, ${routed.directionReversals} reversed CNOTs, ` +
        `${routed.cnotCountBefore} -> ${routed.cnotCountAfter} CNOTs`,
    );
    /** @param {readonly number[]} qubits */
    const allowed = ([a, b]) =>
      couplings.some(([c, d]) => (a === c && b === d) || (!directed && a === d && b === c));
    assert(routed.circuit.gates.every(({ name: gate, qubits }) => gate !== "cx" || allowed(qubits)));
    assert.equal(analysis.equivalence(circuit, routed.circuit).type, "equal");
  }
}
