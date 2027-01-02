// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { createWasmGraph, type WasmGraph } from "./backend/runtime.js";
import { fromWasm, GeoZxError } from "./errors.js";
import { checkOptions } from "./options.js";
import type {
  ApproximateMatrix,
  EdgeId,
  EdgeType,
  EvaluationLimits,
  ExactMatrix,
  ExactScalar,
  Factor,
  GraphSnapshot,
  LayoutPoint,
  Phase,
  RewriteOptions,
  SiteId,
  VertexId,
  VertexType,
} from "./types.js";

export interface GraphOptions {
  /** Dimension of the space. The default, 0, gives an ordinary ZX diagram with one standard site. */
  readonly dimension?: number;
}

export interface VertexOptions {
  readonly type: VertexType;
  /** Only for Z and X vertices. The default is 0. */
  readonly phase?: Phase;
  /** Optional in dimension 0, required otherwise. */
  readonly site?: SiteId;
  /** Display position, as in `Graph.setLayout`. */
  readonly layout?: LayoutPoint;
}

export interface EdgeOptions {
  readonly source: VertexId;
  readonly target: VertexId;
  /** The default is `plain`. */
  readonly type?: EdgeType;
}

export interface Boundaries {
  readonly inputs: readonly VertexId[];
  readonly outputs: readonly VertexId[];
}

const U32_MAX = 2 ** 32 - 1;
const ZERO: Phase = { numerator: 0n, denominator: 1n };

function invalid(detail: string): GeoZxError {
  return new GeoZxError("InvalidArgument", detail);
}

/** Checks an integer that WASM receives as `u32`. */
export function u32(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0 || value > U32_MAX) {
    throw invalid(`${name} must be an integer from 0 to ${U32_MAX}`);
  }
  return value;
}

/** WASM silently truncates a `bigint` to 64 bits, so the range is checked first. */
export function checkId<T extends bigint>(id: T, name: string): T {
  if (typeof id !== "bigint" || id < 0n || id >= 1n << 64n) {
    throw invalid(`${name} must be an ID issued by this graph`);
  }
  return id;
}

/** Checks a text. WASM fails with an invalid memory access when it receives another type. */
export function text<T extends string>(value: T, name: string): T {
  if (typeof value !== "string") throw invalid(`${name} must be a string`);
  return value;
}

/** The three limits in the order the boundary takes them. */
export function limitArguments(limits: EvaluationLimits = {}) {
  checkOptions(limits, ["maxEdges", "maxEntries", "maxWork"]);
  const limit = (value: number | undefined, name: string) =>
    value === undefined ? undefined : u32(value, name);
  return [
    limit(limits.maxEdges, "maxEdges"),
    limit(limits.maxEntries, "maxEntries"),
    limit(limits.maxWork, "maxWork"),
  ] as const;
}

/**
 * Options in the text form that the boundary takes. `names` lists the limits that the operation
 * has besides those of the exact comparison, and `others` the options that the caller reads.
 */
export function settings<Options extends RewriteOptions, Name extends keyof Options & string>(
  options: Options & { readonly [name in Name]?: number },
  names: readonly Name[],
  others: readonly (keyof Options & string)[] = [],
): string {
  const items = [`exact=${verifies(options) ? 1 : 0}`];
  items.push(limitText(options, names, ["verification", "limits", ...others]));
  const [maxEdges, maxEntries, maxWork] = limitArguments(options.limits);
  for (const [name, value] of Object.entries({ maxEdges, maxEntries, maxWork })) {
    if (value !== undefined) items.push(`evaluation.${name}=${value}`);
  }
  return items.join(" ");
}

/** The given limits in the text form of `settings`, where `others` are read by the caller. */
export function limitText<Options extends object, Name extends keyof Options & string>(
  options: Options & { readonly [name in Name]?: number | undefined },
  names: readonly Name[],
  others: readonly (keyof Options & string)[] = [],
): string {
  checkOptions<Options>(options, [...names, ...others]);
  const items: string[] = [];
  for (const name of names) {
    const value = options[name];
    if (value !== undefined) items.push(`${name}=${u32(value, name)}`);
  }
  return items.join(" ");
}

export function verifies({ verification = "exact" }: RewriteOptions): boolean {
  if (verification !== "exact" && verification !== "notRequested") {
    throw invalid(`unknown verification: ${String(verification)}`);
  }
  return verification === "exact";
}

/** Checks numbers without converting other types. */
export function floats(values: readonly number[], name: string): Float64Array {
  return Float64Array.from(values, (x) => float(x, name));
}

/** Includes the `id` of a snapshot, whose vertices can be added as new ones. */
const VERTEX_FIELDS = ["type", "phase", "site", "id", "layout"] as readonly (keyof VertexOptions)[];
const EDGE_FIELDS = ["source", "target", "type", "id"] as readonly (keyof EdgeOptions)[];

function phaseArguments(options: VertexOptions): [string, string] | undefined {
  checkOptions(options, VERTEX_FIELDS);
  const { type, phase } = options;
  const p = phase ?? (type === "Z" || type === "X" ? ZERO : undefined);
  return (
    p && [decimal(p.numerator, "phase.numerator"), decimal(p.denominator, "phase.denominator")]
  );
}

/** The position of a new vertex. It is checked before the vertex is added. */
function layoutArgument({ layout }: VertexOptions): [number, number] | undefined {
  if (layout === undefined) return undefined;
  const point = [float(layout.x, "layout.x"), float(layout.y, "layout.y")] as [number, number];
  if (!point.every(Number.isFinite)) throw new GeoZxError("NonFiniteCoordinate", "layout");
  return point;
}

function siteArgument(handle: WasmGraph, { site }: VertexOptions): SiteId {
  const id = site ?? (handle.standardSite() as SiteId | undefined);
  if (id === undefined) {
    throw invalid("a site is required when the dimension is not 0");
  }
  return checkId(id, "site");
}

export function decimal(value: bigint, name: string): string {
  if (typeof value !== "bigint") {
    throw invalid(`${name} must be a bigint`);
  }
  return value.toString();
}

export function float(value: number, name: string): number {
  if (typeof value !== "number") {
    throw invalid(`${name} must be a number`);
  }
  return value;
}

export type RawScalar = [string, string, string, string, string];

export function toScalar([a, b, c, d, exponent]: RawScalar): ExactScalar {
  // The exponent is a u32, which a number represents exactly.
  return {
    coefficients: [BigInt(a), BigInt(b), BigInt(c), BigInt(d)],
    exponent: Number(exponent),
  };
}

export type RawFactor = [string, string, string];

export function toFactor([power, numerator, denominator]: RawFactor): Factor {
  return { sqrt2Power: BigInt(power), phase: toPhase([numerator, denominator]) };
}

export type RawPhase = [string, string];

export function toPhase([numerator, denominator]: RawPhase): Phase {
  return { numerator: BigInt(numerator), denominator: BigInt(denominator) };
}

interface RawSnapshot {
  dimension: number;
  scalar: RawScalar;
  factor: RawFactor;
  sites: { id: string; coordinates: number[] }[];
  vertices: {
    id: string;
    type: VertexType;
    site: string;
    phase?: [string, string];
    layout?: [number, number];
  }[];
  edges: { id: string; source: string; target: string; type: EdgeType }[];
  inputs: string[];
  outputs: string[];
}

/** What the other modules may do with the handle of a graph. Not part of the public API. */
export interface GraphAccess {
  call<T>(graph: Graph, operation: (handle: WasmGraph) => T): T;
  /** Runs an operation on two graphs. */
  pair<T>(graph: Graph, other: Graph, operation: (handle: WasmGraph, other: WasmGraph) => T): T;
  /** Runs an operation that makes a new diagram, and wraps the result. */
  derive(graph: Graph, operation: (handle: WasmGraph) => WasmGraph): Graph;
  /** Wraps a new diagram, which the graph then owns. */
  adopt(handle: WasmGraph): Graph;
}
export let access: GraphAccess;

const vertexId = (text: string): VertexId => BigInt(text) as VertexId;

/**
 * Handle to a `geozx` diagram, which lives in WASM memory.
 *
 * Call `dispose()` when done, or declare it with `using`. A diagram may be incomplete while it
 * is being built; `validate()` checks that it is complete.
 */
export class Graph {
  readonly dimension: number;
  #handle: WasmGraph | undefined;
  #broken = false;

  static {
    access = {
      call: (graph, operation) => graph.#call(operation),
      pair: (graph, other, operation) => graph.#pair(other, operation),
      derive: (graph, operation) => graph.#derive(operation),
      adopt: (handle) => Graph.#adopt(handle),
    };
  }

  constructor(options: GraphOptions = {}) {
    checkOptions(options, ["dimension"]);
    this.dimension = u32(options.dimension ?? 0, "dimension");
    this.#handle = createWasmGraph(this.dimension);
  }

  #call<T>(operation: (handle: WasmGraph) => T): T {
    if (this.#broken) {
      throw new GeoZxError("Internal", "this graph is unusable after an earlier internal error");
    }
    if (this.#handle === undefined) {
      throw new GeoZxError("Disposed", "this graph has been disposed");
    }
    try {
      return operation(this.#handle);
    } catch (thrown) {
      const error = fromWasm(thrown);
      this.#broken = error.code === "Internal";
      throw error;
    }
  }

  #derive(operation: (handle: WasmGraph) => WasmGraph): Graph {
    return Graph.#adopt(this.#call(operation));
  }

  #pair<T>(other: Graph, operation: (handle: WasmGraph, other: WasmGraph) => T): T {
    if (typeof other !== "object" || other === null || !(#handle in other)) {
      throw invalid("the other diagram must be a Graph");
    }
    // Fails here if the other graph cannot be used, which must not affect this one.
    other.#call(() => {});
    return this.#call((g) => other.#call((o) => operation(g, o)));
  }

  #combine(other: Graph, operation: (handle: WasmGraph, other: WasmGraph) => WasmGraph): Graph {
    return Graph.#adopt(this.#pair(other, operation));
  }

  static #adopt(handle: WasmGraph): Graph {
    const graph = new Graph({ dimension: handle.dimension() });
    graph.#handle?.free();
    graph.#handle = handle;
    return graph;
  }

  /** Returns an independent copy in which every ID keeps its meaning. */
  clone(): Graph {
    return this.#derive((g) => g.duplicate());
  }

  /**
   * Returns the diagram that applies `first` and then this one: the matrix product
   * `this · first`. The outputs of `first` must match the inputs of this graph in number and
   * site, and both graphs must have the same sites.
   *
   * IDs of this graph keep their meaning in the result; those of `first` do not.
   */
  compose(first: Graph): Graph {
    return this.#combine(first, (g, f) => g.compose(f));
  }

  /**
   * Returns the two diagrams side by side, with the boundaries of this graph first. Both graphs
   * must have the same sites.
   *
   * IDs of this graph keep their meaning in the result; those of `other` do not.
   */
  tensor(other: Graph): Graph {
    return this.#combine(other, (g, o) => g.tensor(o));
  }

  /**
   * Returns the adjoint: the conjugate transpose of the linear map. Inputs and outputs are
   * swapped, and phases and the scalar are conjugated. Every ID keeps its meaning.
   */
  adjoint(): Graph {
    return this.#derive((g) => g.adjoint());
  }

  /** Adds a site. It fails in dimension 0, which has only the standard site. */
  addSite(coordinates: readonly number[]): SiteId {
    const values = floats(coordinates, "coordinate");
    return this.#call((g) => g.addSite(values)) as SiteId;
  }

  /** Adds a vertex with a new ID. An `id` from a snapshot is ignored. */
  addVertex(options: VertexOptions): VertexId {
    const [phase, type] = [phaseArguments(options), text(options.type, "type")];
    const layout = layoutArgument(options);
    return this.#call((g) => {
      const id = g.addVertex(type, siteArgument(g, options), phase?.[0], phase?.[1]);
      if (layout) g.setLayout(id, ...layout);
      return id;
    }) as VertexId;
  }

  /** Adds many vertices in one call. When one is invalid, none is added. */
  addVertices(list: readonly VertexOptions[]): VertexId[] {
    // The copy has `undefined` for missing elements, which `map` would skip.
    const vertices = [...list];
    const phases = vertices.flatMap((options) => phaseArguments(options) ?? ["", ""]);
    const types = vertices.map((options) => text(options.type, "type"));
    const layouts = vertices.map(layoutArgument);
    const ids = this.#call((g) => {
      const sites = BigUint64Array.from(vertices, (options) => siteArgument(g, options));
      const added = g.addVertices(types, sites, phases);
      for (const [i, layout] of layouts.entries()) {
        if (layout) g.setLayout(added[i] as bigint, ...layout);
      }
      return added;
    });
    return Array.from(ids) as VertexId[];
  }

  /** Adds an edge. `plain` and `hadamard` edges join vertices at the same site. */
  addEdge(source: VertexId, target: VertexId, type: EdgeType = "plain"): EdgeId {
    checkId(source, "source");
    checkId(target, "target");
    text(type, "type");
    return this.#call((g) => g.addEdge(source, target, type)) as EdgeId;
  }

  /** Adds many edges in one call. When one is invalid, none is added. */
  addEdges(list: readonly EdgeOptions[]): EdgeId[] {
    for (const options of list) checkOptions(options, EDGE_FIELDS);
    const sources = BigUint64Array.from(list, (e) => checkId(e.source, "source"));
    const targets = BigUint64Array.from(list, (e) => checkId(e.target, "target"));
    const types = list.map((e) => text(e.type ?? "plain", "type"));
    return Array.from(this.#call((g) => g.addEdges(sources, targets, types))) as EdgeId[];
  }

  /** Adds a transport between sites. */
  addTransport(source: VertexId, target: VertexId): EdgeId {
    return this.addEdge(source, target, "transport");
  }

  /** Removes a vertex with its edges and its entries in the boundary lists. */
  removeVertex(vertex: VertexId): void {
    checkId(vertex, "vertex");
    this.#call((g) => g.removeVertex(vertex));
  }

  removeEdge(edge: EdgeId): void {
    checkId(edge, "edge");
    this.#call((g) => g.removeEdge(edge));
  }

  /** Sets the order of inputs and outputs. Every boundary vertex occurs exactly once in total. */
  setBoundaries({ inputs, outputs }: Boundaries): void {
    const ids = (list: readonly VertexId[], name: string) =>
      BigUint64Array.from(list, (id) => checkId(id, name));
    const [i, o] = [ids(inputs, "inputs"), ids(outputs, "outputs")];
    this.#call((g) => g.setBoundaries(i, o));
  }

  /** Sets the display position, or clears it with `null`. It does not affect any result. */
  setLayout(vertex: VertexId, layout: LayoutPoint | null): void {
    checkId(vertex, "vertex");
    if (layout === null) {
      this.#call((g) => g.clearLayout(vertex));
      return;
    }
    const [x, y] = [float(layout.x, "layout.x"), float(layout.y, "layout.y")];
    this.#call((g) => g.setLayout(vertex, x, y));
  }

  /** Multiplies the linear map by a number, such as the `factor` that `Circuit.toGraph` returns. */
  multiply({ sqrt2Power, phase }: Factor): void {
    const power = decimal(sqrt2Power, "sqrt2Power");
    const numerator = decimal(phase.numerator, "phase.numerator");
    const denominator = decimal(phase.denominator, "phase.denominator");
    this.#call((g) => g.multiplyFactor(power, numerator, denominator));
  }

  /** Throws if the diagram is incomplete or inconsistent. */
  validate(): void {
    this.#call((g) => g.validate());
  }

  /**
   * Computes the linear map of the diagram exactly, including its scalar.
   *
   * It is meant for checking small diagrams: the cost grows exponentially with the number of
   * edges. Phases must be multiples of π/4.
   */
  evaluate(limits: EvaluationLimits = {}): ExactMatrix {
    const values = limitArguments(limits);
    const raw = JSON.parse(this.#call((g) => g.evaluate(...values))) as {
      inputs: number;
      outputs: number;
      data: RawScalar[];
    };
    return { rows: 2 ** raw.outputs, columns: 2 ** raw.inputs, data: raw.data.map(toScalar) };
  }

  /**
   * Computes the linear map of the diagram in floating point, for any phases. Rounding errors are
   * not bounded. The limits are those of `evaluate`.
   */
  evaluateApproximate(limits: EvaluationLimits = {}): ApproximateMatrix {
    const values = limitArguments(limits);
    return this.#call((g) => {
      const data = g.evaluateApproximate(...values);
      const [inputs, outputs] = [g.inputCount(), g.outputCount()];
      return { rows: 2 ** outputs, columns: 2 ** inputs, data };
    });
  }

  /** Returns a copy of the current diagram. */
  snapshot(): GraphSnapshot {
    const raw = JSON.parse(this.#call((g) => g.snapshot())) as RawSnapshot;
    return {
      dimension: raw.dimension,
      scalar: toScalar(raw.scalar),
      factor: toFactor(raw.factor),
      sites: raw.sites.map((s) => ({
        id: BigInt(s.id) as SiteId,
        coordinates: s.coordinates,
      })),
      vertices: raw.vertices.map(({ id, type, site, phase, layout }) => ({
        id: vertexId(id),
        type,
        site: BigInt(site) as SiteId,
        ...(phase && { phase: toPhase(phase) }),
        ...(layout && { layout: { x: layout[0], y: layout[1] } }),
      })),
      edges: raw.edges.map((e) => ({
        id: BigInt(e.id) as EdgeId,
        source: vertexId(e.source),
        target: vertexId(e.target),
        type: e.type,
      })),
      inputs: raw.inputs.map(vertexId),
      outputs: raw.outputs.map(vertexId),
    };
  }

  /** Frees the WASM memory. It may be called repeatedly; other operations then fail. */
  dispose(): void {
    const handle = this.#handle;
    this.#handle = undefined;
    // After a panic the object stays borrowed, and freeing it would fail again.
    if (!this.#broken) {
      handle?.free();
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
