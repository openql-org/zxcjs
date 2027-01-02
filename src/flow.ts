// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import type { WasmPattern } from "./backend/runtime.js";
import { fromWasm, GeoZxError } from "./errors.js";
import {
  access,
  checkId,
  type Graph,
  limitText,
  type RawFactor,
  type RawPhase,
  type RawScalar,
  settings,
  text as checkText,
  toFactor,
  toPhase,
  toScalar,
  u32,
} from "./graph.js";
import { checkOptions } from "./options.js";
import type { EdgeId, ExactScalar, Factor, Phase, RewriteOptions, SiteId, VertexId } from "./types.js";

export interface FlowOptions {
  /** Largest number of spiders. The default is 256 for gflow and 128 for Pauli flow. */
  readonly maxVertices?: number;
  /** Largest amount of work, in units of `geozx`. The default is 100,000,000. */
  readonly maxWork?: number;
}

/** An order of measurements with the corrections that make every outcome equivalent. */
export interface Flow {
  /** The outputs, then the vertices measured last, and so on to those measured first. */
  readonly layers: readonly (readonly VertexId[])[];
  /** The correction set of each vertex that is not an output. */
  readonly corrections: ReadonlyMap<VertexId, readonly VertexId[]>;
}

export type FlowSearch =
  | { readonly found: true; readonly flow: Flow }
  /** There is no flow: no order is possible for the `blocked` vertices. */
  | { readonly found: false; readonly blocked: readonly VertexId[] };

/** Plane or axis in which a vertex is measured. */
export type Measurement = "XY" | "XZ" | "YZ" | "X" | "Y" | "Z";
export type Measurements = ReadonlyMap<VertexId, Measurement>;

const FLOW_LIMITS = ["maxVertices", "maxWork"] as const;

interface RawFlow {
  layers: string[][];
  corrections: [string, string[]][];
}

const vertex = (id: string) => BigInt(id) as VertexId;

function toFlow({ layers, corrections }: RawFlow): Flow {
  return {
    layers: layers.map((layer) => layer.map(vertex)),
    corrections: new Map(corrections.map(([id, set]) => [vertex(id), set.map(vertex)])),
  };
}

function toSearch(json: string): FlowSearch {
  const raw = JSON.parse(json) as RawFlow | { blocked: string[] };
  return "blocked" in raw
    ? { found: false, blocked: raw.blocked.map(vertex) }
    : { found: true, flow: toFlow(raw) };
}

/** A flow in the text form that the boundary takes. */
function flowText({ layers, corrections }: Flow): string {
  const ids = (list: readonly VertexId[]) => list.map((id) => checkId(id, "vertex")).join(",");
  return [
    ...layers.map((layer) => `layer ${ids(layer)}`),
    ...Array.from(corrections, ([id, set]) => `correct ${ids([id])} ${ids(set)}`),
  ].join("\n");
}

function labels(measurements: Measurements): [BigUint64Array, string[]] {
  const ids = Array.from(measurements.keys(), (id) => checkId(id, "vertex"));
  const names = Array.from(measurements.values(), (name) => checkText(name, "measurement"));
  return [BigUint64Array.from(ids), names];
}

/**
 * Searches a gflow in which every vertex is measured in the XY plane, whatever its phase.
 *
 * The graph must be in the form that `simplify.graphLike` gives. Vertices in the result are its
 * spiders, not its boundary vertices. A graph without gflow can still have a circuit.
 */
export function findGflow(graph: Graph, options: FlowOptions = {}): FlowSearch {
  const text = limitText(options, FLOW_LIMITS);
  return toSearch(access.call(graph, (g) => g.findGflow(text)));
}

/**
 * Throws `InvalidGFlow` unless `flow` is a focused gflow, as `findGflow` gives it: the vertices with
 * an odd number of neighbors in the correction set of a vertex are that vertex and spiders next to
 * outputs. For other gflows, use `validatePauliFlow` with the measurement XY for each vertex.
 */
export function validateGflow(graph: Graph, flow: Flow, options: FlowOptions = {}): void {
  const [certificate, text] = [flowText(flow), limitText(options, FLOW_LIMITS)];
  access.call(graph, (g) => g.validateGflow(certificate, text));
}

/**
 * The measurement for each spider that is not next to an output: X for the phases 0 and π, Y for
 * ±π/2, and XY for all others.
 */
export function xyMeasurements(graph: Graph, options: FlowOptions = {}): Measurements {
  const text = limitText(options, FLOW_LIMITS);
  const json = access.call(graph, (g) => g.xyMeasurements(text));
  const raw = JSON.parse(json) as [string, Measurement][];
  return new Map(raw.map(([id, measurement]) => [vertex(id), measurement]));
}

/**
 * Searches a Pauli flow for the given measurements, which must cover every spider that is not
 * next to an output. The default is `xyMeasurements(graph, options)`.
 *
 * Other measurements describe the graph alone: the phases of the diagram are not used. The graph
 * must be in the form that `simplify.graphLike` gives. Spiders next to inputs can only have the
 * measurements XY, X and Y; others give `InvalidMeasurementLabels`.
 */
export function findPauliFlow(
  graph: Graph,
  measurements?: Measurements,
  options: FlowOptions = {},
): FlowSearch {
  const [ids, names] = labels(measurements ?? xyMeasurements(graph, options));
  const text = limitText(options, FLOW_LIMITS);
  return toSearch(access.call(graph, (g) => g.findPauliFlow(ids, names, text)));
}

/** Throws `InvalidPauliFlow` unless `flow` is a Pauli flow for the measurements. */
export function validatePauliFlow(
  graph: Graph,
  measurements: Measurements,
  flow: Flow,
  options: FlowOptions = {},
): void {
  const [ids, names] = labels(measurements);
  const [certificate, text] = [flowText(flow), limitText(options, FLOW_LIMITS)];
  access.call(graph, (g) => g.validatePauliFlow(ids, names, certificate, text));
}

export type Pauli = "I" | "X" | "Y" | "Z";

/** The operator i^phase · P_out · D · P_in, where D is the linear map of the diagram. */
export interface BoundaryPauli {
  /** The factors of P_out and P_in, in the order of the boundary lists. */
  readonly outputs: readonly Pauli[];
  readonly inputs: readonly Pauli[];
  readonly phase: 0 | 1 | 2 | 3;
}

/** Pauli operators on the edges of a diagram that every vertex preserves up to a sign. */
export interface PauliWeb {
  /**
   * The operators at the source and the target of each edge with an operator other than I. They
   * differ only on `hadamard` edges, which exchange X and Z.
   */
  readonly edges: ReadonlyMap<EdgeId, readonly [Pauli, Pauli]>;
  /** The web proves that this operator is equal to D. */
  readonly boundary: BoundaryPauli;
}

export interface PauliWebs {
  /** With `regions`, a basis of all webs. Each of these acts on inputs or outputs. */
  readonly stabilizers: readonly PauliWeb[];
  /**
   * A basis of the webs that do not act on inputs and outputs, which detect errors. If the
   * `boundary.phase` of one is 2, the linear map of the diagram is zero.
   */
  readonly regions: readonly PauliWeb[];
}

export interface PauliWebOptions {
  /** Largest amount of work, in units of `geozx`. The default is 100,000,000. */
  readonly maxWork?: number;
}

/**
 * A Pauli operator inserted into an edge, next to its source or its target. It acts in the direction
 * away from that vertex: at `target`, from the target to the source. Only the sign of Y depends on
 * the direction.
 */
export interface PauliError {
  readonly edge: EdgeId;
  /** The default is `source`. */
  readonly end?: "source" | "target";
  readonly axis: Pauli;
}

export interface PropagatedErrors {
  /** Indices of the entries of `regions` in `pauliWebs` that detect the errors. */
  readonly syndrome: readonly number[];
  /**
   * The operator that the diagram with the errors is equal to. It is absent if the errors cannot
   * be moved to the inputs and outputs.
   */
  readonly boundary?: BoundaryPauli;
}

/**
 * Finds a basis of the Pauli webs of a diagram, which need not be graph-like. Vertices with phases
 * that are not multiples of π/2 allow only operators of their own color.
 */
export function pauliWebs(graph: Graph, options: PauliWebOptions = {}): PauliWebs {
  const text = limitText(options, ["maxWork"]);
  type RawWeb = { edges: [string, [Pauli, Pauli]][]; boundary: BoundaryPauli };
  const raw = JSON.parse(access.call(graph, (g) => g.pauliWebs(text))) as {
    stabilizers: RawWeb[];
    regions: RawWeb[];
  };
  const web = ({ edges, boundary }: RawWeb): PauliWeb => ({
    edges: new Map(edges.map(([id, axes]) => [BigInt(id) as EdgeId, axes])),
    boundary,
  });
  return { stabilizers: raw.stabilizers.map(web), regions: raw.regions.map(web) };
}

/**
 * Moves Pauli errors to the inputs and outputs of a diagram. Errors at one end of an edge act in the
 * order of the list. If `syndrome` is not empty, the diagram with the errors is zero.
 */
export function propagate(
  graph: Graph,
  errors: readonly PauliError[],
  options: PauliWebOptions = {},
): PropagatedErrors {
  for (const error of errors) checkOptions(error, ["edge", "end", "axis"]);
  const edges = BigUint64Array.from(errors, ({ edge }) => checkId(edge, "edge"));
  const ends = Uint8Array.from(errors, ({ end = "source" }) => {
    if (end !== "source" && end !== "target") {
      throw new GeoZxError("InvalidArgument", `unknown end: ${String(end)}`);
    }
    return end === "source" ? 0 : 1;
  });
  const axes = errors.map(({ axis }) => {
    if (!["I", "X", "Y", "Z"].includes(axis)) {
      throw new GeoZxError("InvalidArgument", `unknown axis: ${String(axis)}`);
    }
    return axis;
  });
  const text = limitText(options, ["maxWork"]);
  const json = access.call(graph, (g) => g.propagatePaulis(edges, ends, axes.join(""), text));
  const { syndrome, boundary } = JSON.parse(json) as {
    syndrome: number[];
    boundary: BoundaryPauli | null;
  };
  return { syndrome, ...(boundary !== null && { boundary }) };
}

export interface PatternOptions extends RewriteOptions {
  /** Largest number of spiders. The default is 128. */
  readonly maxVertices?: number;
  /** Largest amount of work of the flow search, in units of `geozx`. The default is 100,000,000. */
  readonly maxFlowWork?: number;
  /** Largest number of elementary operations of a branch. The default is 20,000. */
  readonly maxOperations?: number;
  /** Largest amount of other work, in units of `geozx`. The default is 20,000,000. */
  readonly maxWork?: number;
}

export type PatternCommand =
  /** Prepares a qubit in the state (|0⟩ + |1⟩) / √2. */
  | { readonly type: "prepare"; readonly qubit: number; readonly site: SiteId }
  | { readonly type: "cz"; readonly qubits: readonly [number, number] }
  /** Performs `measurements[measurement]`, with its corrections, and ends the qubit. */
  | { readonly type: "measure"; readonly measurement: number }
  /** Multiplies the state 1 of a qubit by `exp(iπ · phase)`. */
  | { readonly type: "phase"; readonly qubit: number; readonly phase: Phase }
  | { readonly type: "swap"; readonly qubits: readonly [number, number] };

export interface PatternMeasurement {
  readonly vertex: VertexId;
  readonly qubit: number;
  /**
   * Angle θ of the measurement in the XY plane, as a multiple of π. The outcome 0 projects on
   * (|0⟩ + exp(iθ)|1⟩) / √2, and 1 on (|0⟩ - exp(iθ)|1⟩) / √2.
   */
  readonly angle: Phase;
  /** Gates that follow the outcome 1. */
  readonly corrections: readonly { readonly qubit: number; readonly axis: "X" | "Y" | "Z" }[];
  /** Global phase that belongs to the corrections, as a multiple of π. */
  readonly phaseCorrection: Phase;
}

export interface BranchOptions {
  /** Largest number of vertices, including inputs and outputs. The default is 2,000,000. */
  readonly maxVertices?: number;
}

interface RawPattern {
  inputs: string[];
  outputs: string[];
  qubits: [string, number][];
  commands: (
    | { type: "prepare"; qubit: number; site: string }
    | { type: "phase"; qubit: number; phase: RawPhase }
    | { type: "cz" | "swap"; qubits: [number, number] }
    | { type: "measure"; measurement: number }
  )[];
  measurements: (Omit<PatternMeasurement, "vertex" | "angle" | "phaseCorrection"> & {
    vertex: string;
    angle: RawPhase;
    phaseCorrection: RawPhase;
  })[];
  flow: RawFlow;
  scalar: RawScalar;
  factor: RawFactor;
  semantics: "exact" | "notRequested";
}

function toCommand(raw: RawPattern["commands"][number]): PatternCommand {
  if (raw.type === "prepare") return { ...raw, site: BigInt(raw.site) as SiteId };
  if (raw.type === "phase") return { ...raw, phase: toPhase(raw.phase) };
  return raw;
}

/**
 * A computation by measurements, made by `extractPattern`. It lives in WASM memory: call
 * `dispose()` when done, or declare it with `using`. The properties stay readable.
 *
 * The first qubits are the inputs, in order, and the others are prepared. Carrying out the
 * commands gives the linear map of the diagram, up to `scalar` times `factor`, for any outcomes.
 * The qubits that remain then are `outputQubits`.
 */
export class MeasurementPattern {
  /** Spiders at the inputs and outputs of the diagram. */
  readonly inputs: readonly VertexId[];
  readonly outputs: readonly VertexId[];
  /**
   * The qubit of each spider before the `swap` commands at the end, which can move the outputs to
   * other qubits.
   */
  readonly qubits: ReadonlyMap<VertexId, number>;
  /** The qubit that holds each output after all commands, in the order of `outputs`. */
  readonly outputQubits: readonly number[];
  readonly commands: readonly PatternCommand[];
  /** The measurements in the order in which they are performed. */
  readonly measurements: readonly PatternMeasurement[];
  /** The Pauli flow that gives the order and the corrections. */
  readonly flow: Flow;
  readonly scalar: ExactScalar;
  readonly factor: Factor;
  /** Whether the branch in which all outcomes are 0 was compared with the diagram. */
  readonly semantics: "exact" | "notRequested";
  #handle: WasmPattern | undefined;

  /** @internal */
  constructor(handle: WasmPattern) {
    const raw = JSON.parse(handle.describe()) as RawPattern;
    this.inputs = raw.inputs.map(vertex);
    this.outputs = raw.outputs.map(vertex);
    this.qubits = new Map(raw.qubits.map(([id, qubit]) => [vertex(id), qubit]));
    // The swaps at the end put the outputs on their qubits in ascending order.
    const ends = this.outputs.map((id) => this.qubits.get(id) as number);
    this.outputQubits = ends.sort((a, b) => a - b);
    this.commands = raw.commands.map(toCommand);
    this.measurements = raw.measurements.map((m) => ({
      ...m,
      vertex: vertex(m.vertex),
      angle: toPhase(m.angle),
      phaseCorrection: toPhase(m.phaseCorrection),
    }));
    this.flow = toFlow(raw.flow);
    this.scalar = toScalar(raw.scalar);
    this.factor = toFactor(raw.factor);
    this.semantics = raw.semantics;
    this.#handle = handle;
  }

  #branch(outcomes: readonly boolean[], corrected: boolean, options: BranchOptions): Graph {
    if (this.#handle === undefined) {
      throw new GeoZxError("Disposed", "this pattern has been disposed");
    }
    const bits = Uint8Array.from(outcomes, (outcome) => {
      if (typeof outcome !== "boolean") {
        throw new GeoZxError("InvalidArgument", "an outcome must be a boolean");
      }
      return outcome ? 1 : 0;
    });
    checkOptions(options, ["maxVertices"]);
    const { maxVertices } = options;
    const limit = maxVertices === undefined ? undefined : u32(maxVertices, "maxVertices");
    try {
      return access.adopt(this.#handle.branch(bits, corrected, limit));
    } catch (thrown) {
      throw fromWasm(thrown);
    }
  }

  /**
   * The diagram of the pattern for the given outcomes, one for each measurement, with the
   * corrections. Its linear map is that of the original diagram, including the scalar.
   */
  correctedBranch(outcomes: readonly boolean[], options: BranchOptions = {}): Graph {
    return this.#branch(outcomes, true, options);
  }

  /** As `correctedBranch`, but without corrections. The linear map depends on the outcomes. */
  uncorrectedBranch(outcomes: readonly boolean[], options: BranchOptions = {}): Graph {
    return this.#branch(outcomes, false, options);
  }

  dispose(): void {
    this.#handle?.free();
    this.#handle = undefined;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/**
 * Turns a diagram into a pattern of measurements, using a Pauli flow for `xyMeasurements`.
 *
 * The graph must be in the form that `simplify.graphLike` gives, and is not changed. Without a
 * flow, `NoPauliFlow` is thrown.
 */
export function extractPattern(graph: Graph, options: PatternOptions = {}): MeasurementPattern {
  const names = ["maxVertices", "maxFlowWork", "maxOperations", "maxWork"] as const;
  const text = settings(options, names);
  return new MeasurementPattern(access.call(graph, (g) => g.extractPattern(text)));
}
