// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { createCircuitGraph } from "../backend/runtime.js";
import { fromWasm, GeoZxError } from "../errors.js";
import {
  access,
  type Graph,
  type RawFactor,
  type RawScalar,
  toFactor,
  toScalar,
} from "../graph.js";
import { checkOptions } from "../options.js";
import type { Factor, Phase } from "../types.js";
import { rational } from "./angle.js";
import type { ExtractedCircuit } from "./optimize.js";

/** Number of angles and of qubits of each gate; `[n, Infinity]` takes n qubits or more. */
const GATES = {
  id: [0, 1], x: [0, 1], y: [0, 1], z: [0, 1], h: [0, 1],
  s: [0, 1], sdg: [0, 1], t: [0, 1], tdg: [0, 1], sx: [0, 1], sxdg: [0, 1],
  p: [1, 1], rx: [1, 1], ry: [1, 1], rz: [1, 1], u2: [2, 1], u3: [3, 1],
  cx: [0, 2], cy: [0, 2], cz: [0, 2], ch: [0, 2], csx: [0, 2], swap: [0, 2],
  crx: [1, 2], cry: [1, 2], crz: [1, 2], cu3: [3, 2], cu: [4, 2], rxx: [1, 2], rzz: [1, 2],
  cswap: [0, 3],
  mcx: [0, [1, Infinity]], mcp: [1, [1, Infinity]],
  init: [0, 1], term: [0, 1], barrier: [0, [0, Infinity]],
} as const satisfies Record<string, readonly [number, number | readonly [number, number]]>;

/**
 * Names of the gates.
 *
 * Their matrices are those of the OpenQASM gates of the same name, with
 * `rz(θ) = diag(exp(-iθ/2), exp(iθ/2))` and `p(θ) = diag(1, exp(iθ))`. Controls come first.
 *
 * - `mcx` is X on the last qubit, controlled by all others.
 * - `mcp` multiplies the state in which all its qubits are 1 by `exp(iθ)`.
 * - `init` starts a qubit in the state 0, and `term` ends a qubit by projecting it on 0.
 * - `barrier` has no effect.
 */
export type GateName = keyof typeof GATES;

/** Arity of a built-in gate, shared with readers that check unexpanded calls. */
export function gateArity(name: GateName): { angles: number; min: number; max: number } {
  const [angles, size] = GATES[name];
  const [min, max] = typeof size === "number" ? [size, size] : size;
  return { angles, min, max };
}

export interface Gate {
  readonly name: GateName;
  readonly qubits: readonly number[];
  /** Angles as multiples of π. */
  readonly angles: readonly Phase[];
}

export interface CircuitGraph {
  readonly graph: Graph;
  /** The linear map of the circuit is this number times that of the graph. */
  readonly factor: Factor;
}

export interface CircuitOptions {
  /** Qubits that exist at the start, in any order. The default is all; the others need an `init`. */
  readonly inputs?: readonly number[];
}

export interface CircuitGraphOptions {
  /** Largest number of vertices, including inputs and outputs. The default is 2,000,000. */
  readonly maxVertices?: number;
}

/** Largest number of qubits of a circuit. */
export const MAX_QUBITS = 1_000_000;

const U32_MAX = 2 ** 32 - 1;

function invalid(detail: string): GeoZxError {
  return new GeoZxError("InvalidArgument", detail);
}

/** Gates in the text form that the boundary takes, one per line. */
export function gateText(gates: readonly Gate[]): string {
  const angle = (a: Phase) => `${a.numerator}/${a.denominator}`;
  const line = ({ name, qubits, angles }: Gate) =>
    `${name} ${qubits.join(",")} ${angles.map(angle).join(",")}`;
  return gates.map(line).join("\n");
}

/** The gates of a circuit in which no qubit starts or ends, in the text form of the boundary. */
export function unitaryGates(circuit: Circuit): string {
  if (circuit.inputs.length !== circuit.qubits || circuit.outputs.length !== circuit.qubits) {
    throw new GeoZxError("Unsupported", "a circuit with qubits that start or end within it");
  }
  return gateText(circuit.gates);
}

/** A quantum circuit: a list of gates on numbered qubits. */
export class Circuit {
  readonly qubits: number;
  /** Qubits that exist at the start, in ascending order. */
  readonly inputs: readonly number[];
  readonly #gates: Gate[] = [];
  /** The list returned by `gates`, until a gate is added. */
  #list: readonly Gate[] | undefined;
  readonly #live: Set<number>;

  constructor(qubits: number, options: CircuitOptions = {}) {
    if (!Number.isSafeInteger(qubits) || qubits < 0) {
      throw invalid("the number of qubits must be a non-negative integer");
    }
    if (qubits > MAX_QUBITS) {
      throw new GeoZxError("CircuitLimit", `${qubits} qubits; the largest supported is ${MAX_QUBITS}`);
    }
    checkOptions(options, ["inputs"]);
    this.qubits = qubits;
    const inputs = [...(options.inputs ?? Array.from({ length: qubits }, (_, i) => i))];
    this.#checkQubits(inputs);
    this.inputs = Object.freeze(inputs.sort((a, b) => a - b));
    this.#live = new Set(this.inputs);
  }

  /** The gates added so far. The list and its gates are frozen. */
  get gates(): readonly Gate[] {
    this.#list ??= Object.freeze([...this.#gates]);
    return this.#list;
  }

  /** Qubits that exist at the end, in ascending order. */
  get outputs(): readonly number[] {
    return [...this.#live].sort((a, b) => a - b);
  }

  #checkQubits(qubits: readonly number[]): void {
    for (const qubit of qubits) {
      if (!Number.isInteger(qubit) || qubit < 0 || qubit >= this.qubits) {
        throw invalid(`no such qubit: ${qubit}`);
      }
    }
    if (new Set(qubits).size !== qubits.length) {
      throw invalid(`a qubit is used twice: ${qubits.join(", ")}`);
    }
  }

  /** Appends a gate. Angles are multiples of π. */
  add(name: GateName, qubits: readonly number[], angles: readonly Phase[] = []): this {
    if (!Object.hasOwn(GATES, name)) throw invalid(`unknown gate: ${name}`);
    const [angleCount, size] = GATES[name];
    const [min, max] = typeof size === "number" ? [size, size] : size;
    if (qubits.length < min || qubits.length > max || angles.length !== angleCount) {
      throw invalid(`wrong number of qubits or angles for ${name}`);
    }
    this.#checkQubits(qubits);
    if (name !== "barrier") {
      for (const qubit of qubits) {
        if (this.#live.has(qubit) === (name === "init")) {
          throw invalid(`${name} on qubit ${qubit}, which ${name === "init" ? "exists" : "does not exist"}`);
        }
      }
    }
    if (name === "init") this.#live.add(qubits[0] as number);
    if (name === "term") this.#live.delete(qubits[0] as number);
    const exact = angles.map((a) => {
      if (typeof a?.numerator !== "bigint" || typeof a.denominator !== "bigint") {
        throw invalid("an angle needs a bigint numerator and denominator");
      }
      return Object.freeze(rational(a.numerator, a.denominator));
    });
    this.#gates.push(
      Object.freeze({ name, qubits: Object.freeze([...qubits]), angles: Object.freeze(exact) }),
    );
    this.#list = undefined;
    return this;
  }

  /**
   * Translates the circuit to a diagram, with the inputs and outputs in ascending qubit order.
   * Every angle is kept exactly, and `factor` holds the number by which the diagram differs
   * from the circuit. The diagram is valid by construction, so `validate` is not called.
   */
  toGraph(options: CircuitGraphOptions = {}): CircuitGraph {
    checkOptions(options, ["maxVertices"]);
    const { maxVertices = 2_000_000 } = options;
    if (!Number.isSafeInteger(maxVertices) || maxVertices < 0) {
      throw invalid("maxVertices must be a non-negative safe integer");
    }
    try {
      const result = createCircuitGraph(
        this.qubits,
        Uint32Array.from(this.inputs),
        gateText(this.#gates),
        Math.min(maxVertices, U32_MAX),
      );
      const sqrt2Power = BigInt(result.sqrt2Power());
      const [numerator, denominator] = result.phase().map(BigInt) as [bigint, bigint];
      const handle = result.takeGraph();
      result.free();
      if (handle === undefined) throw new GeoZxError("Internal", "no diagram");
      return { graph: access.adopt(handle), factor: { sqrt2Power, phase: { numerator, denominator } } };
    } catch (thrown) {
      const error = fromWasm(thrown);
      if (error.code !== "ConstructionLimit") throw error;
      throw new GeoZxError(
        "CircuitLimit",
        `more than ${maxVertices} diagram vertices; raise maxVertices to allow it`,
        { cause: error, limit: error.limit },
      );
    }
  }
}

/** Appends the gates that the boundary returns, one per line. */
export function readGates(circuit: Circuit, text: string): Circuit {
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [name, operands = "", angle] = line.split(" ");
    const [numerator, denominator] = (angle?.split("/") ?? []).map(BigInt);
    const angles: Phase[] =
      numerator === undefined || denominator === undefined ? [] : [{ numerator, denominator }];
    circuit.add(name as GateName, operands.split(",").map(Number), angles);
  }
  return circuit;
}

/** The limits of `LocatedExtractOptions`. */
export const EXTRACT_LIMITS = ["maxVertices", "maxGates", "maxWork"] as const;

/** Reads an extracted circuit that the boundary returns. */
export function toExtracted(json: string): ExtractedCircuit {
  const raw = JSON.parse(json) as {
    qubits: number;
    gates: string;
    scalar: RawScalar;
    factor: RawFactor;
    semantics: ExtractedCircuit["semantics"];
  };
  return {
    circuit: readGates(new Circuit(raw.qubits), raw.gates),
    scalar: toScalar(raw.scalar),
    factor: toFactor(raw.factor),
    semantics: raw.semantics,
  };
}
