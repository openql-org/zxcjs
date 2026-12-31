// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { rational } from "../circuit/angle.js";
import { Circuit, type GateName } from "../circuit/circuit.js";
import { atLine, failure, gateLimit, type ParseOptions, tooManyGates } from "./options.js";

const SINGLE: Record<string, GateName> = {
  h: "h",
  x: "x",
  not: "x",
  tof: "x",
  y: "y",
  z: "z",
  zd: "z",
  s: "s",
  p: "s",
  "s*": "sdg",
  "p*": "sdg",
  t: "t",
  "t*": "tdg",
};
const ONE = rational(1n);

/**
 * Reads a circuit in the `.qc` or `.tfc` format.
 *
 * All variables become qubits, numbered in the order of first mention. Explicit `.c` constants
 * prepare the variables missing from `.i`, in `.v` order. Without `.c`, all variables are inputs
 * unless `zeroAncillas` is set. The output list `.o` does not project away other wires.
 * A file with more than one circuit is rejected.
 */
export function parseQc(text: string, options: ParseOptions = {}): Circuit {
  const limit = gateLimit(options);
  let gates = 0;
  const labels = new Map<string, number>();
  /** The variables of `.v`, and the first mention of each one in other lists. */
  let declared: Set<string> | undefined;
  const mentioned = new Map<string, number>();
  let circuit: Circuit | undefined;
  let inputs: string[] | undefined;
  let constants: { values: string; line: number } | undefined;
  let ended = false;
  let number = 0;
  for (const raw of text.split(/\r?\n/)) {
    number += 1;
    const line = number;
    const words = raw.replace(/#.*$/, "").split(/[\s,]+/).filter((word) => word !== "");
    const [head, ...rest] = words;
    if (head === undefined) continue;
    if (ended) throw failure(line, `"${head}" after the end of the circuit`, "Unsupported");
    if (circuit === undefined) {
      if (head === "BEGIN" && rest.length === 0) {
        for (const [label, at] of mentioned) {
          if (declared?.has(label) === false) throw failure(at, `"${label}" is not listed in .v`);
        }
        if (constants && inputs === undefined) throw failure(constants.line, ".c requires an .i list");
        const listed = constants || options.zeroAncillas ? inputs?.map((l) => labels.get(l) as number) : undefined;
        const inputSet = new Set(listed);
        const ancillas = [...(declared ?? labels.keys())].filter((label) => !inputSet.has(labels.get(label) as number));
        if (constants && constants.values.length !== ancillas.length) {
          throw failure(constants.line, "the number of constants differs from the variables missing in .i");
        }
        circuit = new Circuit(labels.size, listed && { inputs: listed });
        if (listed) for (const [i, label] of ancillas.entries()) {
          const qubit = labels.get(label) as number;
          const one = constants?.values[i] === "1";
          gates += one ? 2 : 1;
          if (gates > limit) throw tooManyGates(line, limit);
          circuit.add("init", [qubit]);
          if (one) circuit.add("x", [qubit]);
        }
      } else if (head === ".v" || head === ".i" || head === ".o") {
        if (head === ".v") declared ??= new Set();
        for (const label of rest) {
          if (!labels.has(label)) labels.set(label, labels.size);
          if (head === ".v") declared?.add(label);
          else if (!mentioned.has(label)) mentioned.set(label, line);
        }
        if (head === ".i") inputs = [...(inputs ?? []), ...rest];
      } else if (head === ".c") {
        const values = rest.join("");
        if (constants || !/^[01]*$/.test(values)) throw failure(line, "invalid or repeated .c constants");
        constants = { values, line };
      } else if (head === "BEGIN") throw failure(line, "a subcircuit", "Unsupported");
      else if (head !== ".ol") throw failure(line, `unexpected "${head}"`);
      continue;
    }
    if (head === "END") {
      ended = true;
      continue;
    }
    const qubits = rest.map((label) => {
      const qubit = labels.get(label);
      if (qubit === undefined) throw failure(line, `no variable "${label}"`);
      return qubit;
    });
    gates += 1;
    if (gates > limit) throw tooManyGates(line, limit);
    const target = circuit;
    atLine(line, () => addGate(target, line, head.toLowerCase(), qubits));
  }
  if (circuit === undefined || !ended) {
    throw failure(number, `missing "${circuit === undefined ? "BEGIN" : "END"}"`);
  }
  return circuit;
}

function addGate(circuit: Circuit, line: number, name: string, qubits: number[]): void {
  if (qubits.length === 0) throw failure(line, `"${name}" without a qubit`);
  // t3 is a Toffoli gate and f3 a controlled swap, on the given number of qubits.
  const [, kind, digits] = /^([tf])(\d+)$/.exec(name) ?? [];
  if (digits !== undefined && Number(digits) !== qubits.length) {
    throw failure(line, `"${name}" with ${qubits.length} qubits`);
  }
  const single = Object.hasOwn(SINGLE, name) ? SINGLE[name] : undefined;
  if (qubits.length === 1 && single !== undefined) circuit.add(single, qubits);
  else if (qubits.length === 1 && kind === "t") circuit.add("x", qubits);
  else if (kind === "t" || name === "tof" || (name === "cnot" && qubits.length === 2)) {
    circuit.add(qubits.length === 2 ? "cx" : "mcx", qubits);
  } else if (["z", "zd", "cz", "ccz"].includes(name) && qubits.length > 1) {
    if (qubits.length === 2) circuit.add("cz", qubits);
    else circuit.add("mcp", qubits, [ONE]);
  } else if ((name === "swap" || kind === "f") && qubits.length === 2) circuit.add("swap", qubits);
  else if (kind === "f" && qubits.length === 3) circuit.add("cswap", qubits);
  else throw failure(line, `gate "${name}" on ${qubits.length} qubits`, "Unsupported");
}
