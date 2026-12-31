// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { circuits } from "./backend/runtime.js";
import { type Circuit, unitaryGates } from "./circuit/circuit.js";
import type { CircuitLimits } from "./circuit/optimize.js";
import { call, GeoZxError } from "./errors.js";
import {
  access,
  type Graph,
  limitText,
  type RawFactor,
  type RawScalar,
  toFactor,
  toScalar,
} from "./graph.js";
import type { ExactScalar, Factor } from "./types.js";

export interface EquivalenceOptions extends CircuitLimits {
  /** Largest amount of work, in units of `geozx`. The default is 1,000,000,000. */
  readonly maxWork?: number;
}

export type Equivalence =
  /** The linear maps are equal, including their scalars. */
  | { readonly type: "equal" }
  /** The linear map of the first circuit is `scalar` times `factor` times that of the second. */
  | { readonly type: "proportional"; readonly scalar: ExactScalar; readonly factor: Factor }
  /** The linear maps differ by more than a number. */
  | { readonly type: "different" }
  /** The simplification did not decide. The circuits may be equal or not. */
  | { readonly type: "undecided" };

export interface DecompositionOptions extends CircuitLimits {
  /** Largest number of diagrams in the sum. The default is 1,048,576. */
  readonly maxTerms?: number;
  /** Largest amount of work, in units of `geozx`. The default is 1,000,000,000. */
  readonly maxWork?: number;
}

export interface DecomposedValue {
  readonly value: ExactScalar;
  /** Number of diagrams that were added up. */
  readonly terms: number;
}

const SIZE = ["maxQubits", "maxGates"] as const;
const DECOMPOSITION = ["maxTerms", "maxWork"] as const;

/**
 * Compares two circuits by simplifying the diagram of one followed by the inverse of the other.
 * It works for many more qubits than comparing matrices, but it may not decide.
 */
export function equivalence(
  first: Circuit,
  second: Circuit,
  options: EquivalenceOptions = {},
): Equivalence {
  const text = limitText(options, [...SIZE, "maxWork"]);
  const [a, b] = [unitaryGates(first), unitaryGates(second)];
  const raw = call<
    | Exclude<Equivalence, { type: "proportional" }>
    | { type: "proportional"; scalar: RawScalar; factor: RawFactor }
  >(() => circuits.equivalence(first.qubits, a, second.qubits, b, text));
  if (raw.type !== "proportional") return raw;
  return { ...raw, scalar: toScalar(raw.scalar), factor: toFactor(raw.factor) };
}

function toValue({ value, terms }: { value: RawScalar; terms: number }): DecomposedValue {
  return { value: toScalar(value), terms };
}

function bitText(bits: readonly number[]): string {
  if (bits.some((bit) => bit !== 0 && bit !== 1)) {
    throw new GeoZxError("InvalidArgument", "a bit must be 0 or 1");
  }
  return bits.join("");
}

/**
 * The exact entry of the matrix of a circuit in the column `input` and the row `output`, with
 * the bit of qubit 0 first. Phases must be multiples of π/4.
 *
 * The time grows exponentially with the number of phases that are odd multiples of π/4 and stay
 * after the simplification, and not with the number of qubits.
 */
export function amplitude(
  circuit: Circuit,
  input: readonly number[],
  output: readonly number[],
  options: DecompositionOptions = {},
): DecomposedValue {
  const text = limitText(options, [...SIZE, ...DECOMPOSITION]);
  const [gates, from, to] = [unitaryGates(circuit), bitText(input), bitText(output)];
  return toValue(call(() => circuits.amplitude(circuit.qubits, gates, from, to, text)));
}

/** The exact number that a diagram without inputs and outputs stands for, as in `amplitude`. */
export function closedValue(
  graph: Graph,
  options: Omit<DecompositionOptions, keyof CircuitLimits> = {},
): DecomposedValue {
  const text = limitText(options, DECOMPOSITION);
  return toValue(JSON.parse(access.call(graph, (g) => g.closedValue(text))));
}
