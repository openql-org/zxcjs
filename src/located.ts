// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import type { WasmLocated } from "./backend/runtime.js";
import { EXTRACT_LIMITS, toExtracted } from "./circuit/circuit.js";
import type { ExtractedCircuit } from "./circuit/optimize.js";
import { fromWasm, GeoZxError } from "./errors.js";
import {
  findGflow,
  findPauliFlow,
  type FlowOptions,
  type FlowSearch,
  type Measurements,
} from "./flow.js";
import { access, checkId, type Graph, settings, u32 } from "./graph.js";
import { toReduction } from "./records.js";
import type {
  GraphLikeOptions,
  GraphLikeReport,
  RewriteOptions,
  SimplifyOptions,
  SiteId,
} from "./types.js";

export interface LocatedExtractOptions extends RewriteOptions {
  /** Largest number of vertices of the diagram. The default is 256. */
  readonly maxVertices?: number;
  /** Largest number of gates. The default is 10,000. */
  readonly maxGates?: number;
  /** Largest amount of work, in units of `geozx`. The default is 10,000,000. */
  readonly maxWork?: number;
}

export interface LocatedCircuit extends ExtractedCircuit {
  /**
   * The circuit as a diagram at the hub, joined to the original boundary sites by transports. Its
   * linear map is that of the original diagram, including the scalar. It is a new graph, to be
   * freed with `dispose()`.
   */
  readonly graph: Graph;
}

/**
 * A diagram in graph-like form, computed at one site, the hub, while its inputs and outputs keep
 * their sites. It is made by `geometry.normalizeAt`, and lives in WASM memory: call `dispose()`
 * when done, or declare it with `using`.
 */
export class LocatedDiagram {
  #handle: WasmLocated | undefined;

  /** @internal */
  constructor(handle: WasmLocated) {
    this.#handle = handle;
  }

  #call<T>(operation: (handle: WasmLocated) => T): T {
    if (this.#handle === undefined) {
      throw new GeoZxError("Disposed", "this diagram has been disposed");
    }
    try {
      return operation(this.#handle);
    } catch (thrown) {
      const error = fromWasm(thrown);
      // After a panic the object stays borrowed, and neither using nor freeing it is possible.
      if (error.code === "Internal") this.#handle = undefined;
      throw error;
    }
  }

  #withLogical<T>(operation: (graph: Graph) => T): T {
    const graph = this.logical();
    try {
      return operation(graph);
    } finally {
      graph.dispose();
    }
  }

  /** Whether every change since the original diagram was compared exactly. */
  get semantics(): "exact" | "notRequested" {
    return this.#call((d) => d.semantics()) as "exact" | "notRequested";
  }

  /**
   * Returns a copy of the graph-like diagram in dimension 0, without the sites. Functions such as
   * `flow.extractPattern` take it. Changing it does not change this object.
   */
  logical(): Graph {
    return access.adopt(this.#call((d) => d.logical()));
  }

  /** Returns the diagram at the hub, joined to the original boundary sites by transports. */
  toGraph(): Graph {
    return access.adopt(this.#call((d) => d.toGraph()));
  }

  /** As `simplify.clifford`. After any error the diagram is as before. */
  clifford(options: SimplifyOptions = {}): GraphLikeReport {
    const maxSteps = u32(options.maxSteps ?? 1000, "maxSteps");
    const text = settings(options, [], ["maxSteps"]);
    return toReduction(this.#call((d) => d.reduce(maxSteps, text)));
  }

  /** As `flow.findGflow`, on `logical()`. The flow says nothing about transport costs. */
  findGflow(options?: FlowOptions): FlowSearch {
    return this.#withLogical((graph) => findGflow(graph, options));
  }

  /** As `flow.findPauliFlow`, on `logical()`. The flow says nothing about transport costs. */
  findPauliFlow(measurements?: Measurements, options?: FlowOptions): FlowSearch {
    return this.#withLogical((graph) => findPauliFlow(graph, measurements, options));
  }

  /** As `optimize.extract`, and also returns the circuit as a diagram with sites. */
  extract(options: LocatedExtractOptions = {}): LocatedCircuit {
    const text = settings(options, EXTRACT_LIMITS);
    const handle = this.#call((d) => d.extract(text));
    try {
      return { ...toExtracted(handle.describe()), graph: access.adopt(handle.toGraph()) };
    } catch (thrown) {
      throw fromWasm(thrown);
    } finally {
      handle.free();
    }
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
 * Brings a diagram with vertices at several sites to graph-like form at one of them, the hub. The
 * given graph is not changed.
 *
 * All computation moves to the hub, and transports lead from there to the sites of the inputs and
 * outputs. The linear map stays the same, but the transport cost can increase; compare it with
 * `quantitative.compareCosts`.
 */
export function normalizeAt(
  graph: Graph,
  hub: SiteId,
  options: GraphLikeOptions = {},
): LocatedDiagram {
  checkId(hub, "hub");
  const text = settings(options, ["maxVertices", "maxEdges", "maxSteps"]);
  return new LocatedDiagram(access.call(graph, (g) => g.normalizeAt(hub, text)));
}
