// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { circuits, optimizePhases, routeGates } from "../backend/runtime.js";
import { call, GeoZxError } from "../errors.js";
import {
  access,
  type Graph,
  limitText,
  type RawFactor,
  type RawScalar,
  settings,
  text as checkText,
  toFactor,
  toScalar,
  u32,
} from "../graph.js";
import type { ExactScalar, Factor, RewriteOptions } from "../types.js";
import { Circuit, type GateName, gateText, readGates, toExtracted } from "./circuit.js";

export interface ExtractOptions extends RewriteOptions {
  /** Largest number of qubits. The default is 64. */
  readonly maxQubits?: number;
  /** Largest number of gates. The default is 10,000. */
  readonly maxGates?: number;
  /** Largest amount of work, in units of `geozx`. The default is 1,000,000,000. */
  readonly maxWork?: number;
}

export interface CircuitOptimizationOptions extends RewriteOptions {
  /** Largest number of qubits. The default is 64. */
  readonly maxQubits?: number;
  /** Largest number of gates, before and after. The default is 10,000. */
  readonly maxGates?: number;
  /** Largest amount of work, in units of `geozx`. The default is 10,000,000. */
  readonly maxWork?: number;
}

export interface TeleportOptions extends RewriteOptions {
  /** Largest number of qubits. The default is 64. */
  readonly maxQubits?: number;
  /** Largest number of gates, before and after. The default is 10,000. */
  readonly maxGates?: number;
  /** Largest amount of work, in units of `geozx`. The default is 1,000,000,000. */
  readonly maxWork?: number;
}

export interface CircuitLimits {
  /** Largest number of qubits. The default is 64. */
  readonly maxQubits?: number;
  /** Largest number of gates, before and after. The default is 10,000. */
  readonly maxGates?: number;
}

export interface BasicOptions extends CircuitLimits {
  /**
   * Allows `mcx` and `mcp` to use other qubits, and adds this number of qubits after those of the
   * circuit. They start in the state 0 and end in it. With enough of them, `mcx` needs no phases
   * finer than π/4. By default, such gates act only on their own qubits.
   */
  readonly ancillas?: number;
}

export interface TReductionOptions extends CircuitLimits {
  /** Largest amount of work, in units of `geozx`. The default is 100,000,000. */
  readonly maxWork?: number;
  /** Whether new blocks are compared with the old ones, which is exact at any size. */
  readonly verification?: "exact" | "notRequested";
}

export interface RotationOptions extends CircuitLimits {
  /** Number of rotations examined together when the next gate is chosen. The default is 64. */
  readonly window?: number;
  /** Largest amount of work, in units of `geozx`. The default is 2^30. */
  readonly maxWork?: number;
}

export interface PhaseOptions extends CircuitOptimizationOptions {
  /**
   * When a rewritten block of gates replaces the original one:
   *
   * - `nonIncreasingCnot`, the default: when it has no more CNOTs, and fewer T gates, CNOTs or
   *   gates.
   * - `tCountThenCnot`: when it has fewer T gates, or as many and fewer CNOTs or gates.
   * - `always`.
   */
  readonly policy?: "nonIncreasingCnot" | "tCountThenCnot" | "always";
}

export interface RouteOptions extends CircuitOptimizationOptions {
  /** Whether a coupling allows CNOTs only from its first qubit to its second. */
  readonly directed?: boolean;
}

export interface ExtractedCircuit {
  readonly circuit: Circuit;
  /** The linear map of the diagram is `scalar` times `factor` times that of the circuit. */
  readonly scalar: ExactScalar;
  readonly factor: Factor;
  readonly semantics: "exact" | "notRequested";
}

export interface PhaseReport {
  readonly circuit: Circuit;
  /** The linear map of the given circuit is this number times that of the new one. */
  readonly factor: Factor;
  /** Number of phases that were merged into others. */
  readonly mergedPhases: number;
  readonly cnotCountBefore: number;
  readonly cnotCountAfter: number;
  /** Absent when a phase is not a multiple of π/4. */
  readonly tCountBefore?: number;
  readonly tCountAfter?: number;
  readonly semantics: "exact" | "notRequested";
}

/** Size of a circuit in the gates `h`, `cx`, and Z and X phases. */
export interface CircuitCost {
  readonly gates: number;
  readonly cnots: number;
  /** Number of layers when each gate takes one, and gates on different qubits share layers. */
  readonly depth: number;
}

export interface BasicReport {
  readonly circuit: Circuit;
  /** The linear map of the given circuit is this number times that of the new one. */
  readonly factor: Factor;
  readonly cost: CircuitCost;
  /** Absent when a phase is not a multiple of π/4. */
  readonly tCount?: number;
}

export interface LocalReport {
  readonly circuit: Circuit;
  /** The linear map of the given circuit is this number times that of the new one. */
  readonly factor: Factor;
  readonly before: CircuitCost;
  readonly after: CircuitCost;
}

export interface TeleportReport {
  readonly circuit: Circuit;
  /** The linear map of the given circuit is this number times that of the new one. */
  readonly factor: Factor;
  /** Number of gates with phases that are not multiples of π/2. */
  readonly nonCliffordBefore: number;
  readonly nonCliffordAfter: number;
  readonly stop: "noMatch" | "stepLimit";
  readonly semantics: "exact" | "notRequested";
}

export interface TReductionReport {
  readonly circuit: Circuit;
  /** The linear map of the given circuit is this number times that of the new one. */
  readonly factor: Factor;
  /** Number of gates with phases that are not multiples of π/2. */
  readonly nonCliffordBefore: number;
  readonly nonCliffordAfter: number;
  /** Number of blocks of CNOTs and Z phases, and of those that were replaced. */
  readonly blocks: number;
  readonly replacedBlocks: number;
  /** False if `maxWork` was used up. The remaining blocks are then as before. */
  readonly complete: boolean;
  readonly semantics: "exact" | "notRequested";
}

export interface RotationReport {
  readonly circuit: Circuit;
  /** The linear map of the given circuit is `scalar` times `factor` times that of the new one. */
  readonly scalar: ExactScalar;
  readonly factor: Factor;
  /** Number of rotations whose angles are not multiples of π/2. */
  readonly rotations: number;
  readonly cnotCountBefore: number;
  readonly cnotCountAfter: number;
  /** False if the new circuit was not smaller, and the given one is returned. */
  readonly replaced: boolean;
  /** False if a limit ended the synthesis. */
  readonly complete: boolean;
}

export interface RouteReport {
  readonly circuit: Circuit;
  /** The linear map of the given circuit is this number times that of the new one. */
  readonly factor: Factor;
  /** Number of swaps added, each of which is three CNOTs. */
  readonly swaps: number;
  /** Number of CNOTs reversed with four H gates. */
  readonly directionReversals: number;
  readonly addedHadamards: number;
  readonly cnotCountBefore: number;
  readonly cnotCountAfter: number;
  readonly semantics: "exact" | "notRequested";
}

const CIRCUIT_LIMITS = ["maxQubits", "maxGates", "maxWork"] as const;

/**
 * The unitary part of a circuit in the text form that the boundary takes, and a function that
 * reads a replacement for it. Every `init` can move to the start and every `term` to the end, as
 * long as no qubit is used again, so a circuit with an equal unitary part has an equal linear map.
 * The replacement can have further qubits, and can use those that never exist in the circuit. Both
 * start and end in the state 0.
 */
function unitaryPart(circuit: Circuit): { text: string; read: (text: string, ancillas?: number) => Circuit } {
  const ended = new Set<number>();
  for (const { name, qubits } of circuit.gates) {
    const [qubit] = qubits as [number];
    if (name === "term") ended.add(qubit);
    if (name === "init" && ended.has(qubit)) {
      throw new GeoZxError("Unsupported", `qubit ${qubit} starts again after its end`);
    }
  }
  const only = (kind: GateName) => circuit.gates.filter(({ name }) => name === kind);
  const [starts, ends] = [only("init"), only("term")];
  const body = circuit.gates.filter(({ name }) => name !== "init" && name !== "term");
  const started = new Set([...circuit.inputs, ...starts.map(({ qubits }) => qubits[0])]);
  const read = (text: string, ancillas = 0) => {
    const used = new Set(text.split("\n").flatMap((line) => (line.split(" ")[1] ?? "").split(",").map(Number)));
    const idle = Array.from({ length: circuit.qubits }, (_, i) => i).filter((q) => !started.has(q) && used.has(q));
    const result = new Circuit(circuit.qubits + ancillas, { inputs: circuit.inputs });
    const added = [...idle, ...Array.from({ length: ancillas }, (_, i) => circuit.qubits + i)];
    for (const { name, qubits } of starts) result.add(name, qubits);
    for (const qubit of added) result.add("init", [qubit]);
    readGates(result, text);
    for (const qubit of added) result.add("term", [qubit]);
    for (const { name, qubits } of ends) result.add(name, qubits);
    return result;
  };
  return { text: gateText(body), read };
}

type Raw<Report> = Omit<Report, "circuit" | "factor"> & { gates: string; factor: RawFactor };

/**
 * Extracts a circuit from a diagram, such as a result of `simplify.reduce`. The diagram is not
 * changed. The first qubit is the first entry of the boundary lists. All vertices must be at one
 * site, without transports.
 *
 * It fails with `ExtractionStalled` for diagrams that the method cannot handle, which does not
 * mean that no circuit exists. The circuit is not always smaller than one the diagram came from.
 */
export function extract(graph: Graph, options: ExtractOptions = {}): ExtractedCircuit {
  const text = settings(options, CIRCUIT_LIMITS);
  return toExtracted(access.call(graph, (g) => g.extractProgram(text)));
}

const SIZE = ["maxQubits", "maxGates"] as const;

/**
 * Translates a circuit to `h`, `cx`, and Z and X phases, and counts them. Barriers are left out.
 * The number of gates that `mcx` and `mcp` need grows exponentially with their controls, unless
 * `ancillas` lets them use other qubits.
 */
export function basicGates(circuit: Circuit, options: BasicOptions = {}): BasicReport {
  const [text, gates] = [limitText(options, [...SIZE, "ancillas"]), unitaryPart(circuit)];
  const { gates: result, factor, tCount, ...report } = call<
    Raw<BasicReport> & { tCount: number | null }
  >(() => circuits.basic(circuit.qubits, gates.text, text));
  return {
    ...report,
    circuit: gates.read(result, options.ancillas),
    factor: toFactor(factor),
    ...(tCount !== null && { tCount }),
  };
}

/**
 * Cancels pairs of `h` and `cx`, adds up phases, and removes `h` around a phase, also when gates
 * that commute with them are in between. The result has only the gates of `basicGates`.
 */
export function local(circuit: Circuit, options: CircuitLimits = {}): LocalReport {
  const [text, gates] = [limitText(options, SIZE), unitaryPart(circuit)];
  const { gates: result, factor, ...report } = call<Raw<LocalReport>>(() =>
    circuits.local(circuit.qubits, gates.text, text),
  );
  return { ...report, circuit: gates.read(result), factor: toFactor(factor) };
}

/**
 * Merges phases anywhere in a circuit that the simplification of its diagram finds to act
 * together. The other gates stay as they are, so the number of CNOTs does not grow. The result
 * has only the gates of `basicGates`.
 */
export function teleport(circuit: Circuit, options: TeleportOptions = {}): TeleportReport {
  const [text, gates] = [settings(options, CIRCUIT_LIMITS), unitaryPart(circuit)];
  const { gates: result, factor, ...report } = call<Raw<TeleportReport>>(() =>
    circuits.teleport(circuit.qubits, gates.text, text),
  );
  return { ...report, circuit: gates.read(result), factor: toFactor(factor) };
}

/**
 * Lowers the number of T gates within blocks of CNOTs and Z phases, by identities between the
 * phases of many parities of qubits. A block is replaced when it has fewer phases that are not
 * multiples of π/2, or as many and fewer CNOTs or gates; the number of CNOTs can grow in the first
 * case. `teleport` before it merges phases across blocks. The result has only the gates of
 * `basicGates`.
 */
export function reduceT(circuit: Circuit, options: TReductionOptions = {}): TReductionReport {
  const [text, gates] = [settings(options, CIRCUIT_LIMITS), unitaryPart(circuit)];
  const { gates: result, factor, ...report } = call<Raw<TReductionReport>>(() =>
    circuits.reduceT(circuit.qubits, gates.text, text),
  );
  return { ...report, circuit: gates.read(result), factor: toFactor(factor) };
}

/**
 * Rebuilds a circuit from its rotations about products of Pauli operators, to use fewer CNOTs.
 * Phases are neither merged nor split, so use `teleport` before and `local` after it. The circuit
 * is returned as it was, in the gates of `basicGates`, unless the new one is smaller.
 */
export function pauliRotations(circuit: Circuit, options: RotationOptions = {}): RotationReport {
  const [text, gates] = [limitText(options, [...CIRCUIT_LIMITS, "window"]), unitaryPart(circuit)];
  const { gates: result, scalar, factor, ...report } = call<
    Omit<Raw<RotationReport>, "scalar"> & { scalar: RawScalar }
  >(() => circuits.rotations(circuit.qubits, gates.text, text));
  return { ...report, circuit: gates.read(result), scalar: toScalar(scalar), factor: toFactor(factor) };
}

/**
 * Merges phases on the same parity of qubits within blocks of CNOTs and Z phases. The result has
 * the same linear map up to `factor`, and only the gates that `route` returns.
 */
export function phases(circuit: Circuit, options: PhaseOptions = {}): PhaseReport {
  const text = settings(options, CIRCUIT_LIMITS, ["policy"]);
  const gates = unitaryPart(circuit);
  const policy = checkText(options.policy ?? "nonIncreasingCnot", "policy");
  const { gates: result, factor, tCountBefore, tCountAfter, ...report } = call<
    Raw<PhaseReport> & { tCountBefore: number | null; tCountAfter: number | null }
  >(() => optimizePhases(circuit.qubits, gates.text, policy, text));
  return {
    ...report,
    circuit: gates.read(result),
    factor: toFactor(factor),
    ...(tCountBefore !== null && { tCountBefore }),
    ...(tCountAfter !== null && { tCountAfter }),
  };
}

/**
 * Returns a circuit with the same linear map up to `factor` in which CNOTs act only on coupled
 * qubits. Every qubit is where it was at the end. `NoRoute` is thrown when a CNOT joins
 * unconnected qubits.
 *
 * Gates are first translated to `h`, `cx`, and Z and X phases; barriers are left out. The number
 * of gates that `mcx` and `mcp` need grows exponentially with their controls. `init` and `term`
 * move to the start and the end.
 */
export function route(
  circuit: Circuit,
  couplings: readonly (readonly [number, number])[],
  options: RouteOptions = {},
): RouteReport {
  const text = settings(options, CIRCUIT_LIMITS, ["directed"]);
  const gates = unitaryPart(circuit);
  if (couplings.some((pair) => pair.length !== 2)) {
    throw new GeoZxError("InvalidArgument", "a coupling needs two qubits");
  }
  const directed = options.directed ?? false;
  if (typeof directed !== "boolean") {
    throw new GeoZxError("InvalidArgument", "directed must be a boolean");
  }
  const pairs = Uint32Array.from(couplings.flat(), (qubit) => u32(qubit, "coupling"));
  const { gates: result, factor, ...report } = call<Raw<RouteReport>>(() =>
    routeGates(circuit.qubits, gates.text, pairs, directed, text),
  );
  return { ...report, circuit: gates.read(result), factor: toFactor(factor) };
}
