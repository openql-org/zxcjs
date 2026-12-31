// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { GeoZxError } from "./errors.js";
import {
  access,
  type Graph,
  type RawFactor,
  type RawPhase,
  type RawScalar,
  settings,
  text as checkText,
  toFactor,
  toPhase,
  toScalar,
} from "./graph.js";
import { GEOMETRIC_RULES, reduce as removeClifford, run, ZX_RULES } from "./rewrite.js";
import type {
  ReduceOptions,
  ReduceRule,
  GraphLikeOptions,
  GraphLikeReport,
  PhaseGadgetOptions,
  PhaseGadgetReport,
  RuleOptions,
  SimplifyOptions,
  SimplifyReport,
  VertexId,
} from "./types.js";

/** Fuses neighboring spiders of the same color. */
export function spider(graph: Graph, options?: RuleOptions): SimplifyReport {
  return run(graph, ["ZX_Z_FUSION", "ZX_X_FUSION"], options);
}

/** Removes identities, including spiders with phase 0 and two legs. No leg may be a transport. */
export function identity(graph: Graph, options?: RuleOptions): SimplifyReport {
  return run(graph, ["ZX_IDENTITY"], options);
}

/** Cancels pairs of neighboring H vertices. */
export function hadamard(graph: Graph, options?: RuleOptions): SimplifyReport {
  return run(graph, ["ZX_HH"], options);
}

/** Applies all of `rewrite.ZX_RULES`. */
export function basic(graph: Graph, options?: RuleOptions): SimplifyReport {
  return run(graph, ZX_RULES, options);
}

/** Applies all of `rewrite.GEOMETRIC_RULES`, none of which raises the transport cost. */
export function transport(graph: Graph, options?: RuleOptions): SimplifyReport {
  return run(graph, GEOMETRIC_RULES, options);
}

/**
 * Brings a diagram to graph-like form: all vertices are Z spiders, joined by at most one
 * `hadamard` edge, and each boundary vertex has a spider of its own on a `plain` edge.
 *
 * `clifford`, `phaseGadgets` and `optimize.extract` need this form. All vertices must be at one
 * site, without transports; otherwise use `geometry.forget` first. After any error the graph is
 * as before.
 */
export function graphLike(graph: Graph, options: GraphLikeOptions = {}): void {
  const text = settings(options, ["maxVertices", "maxEdges", "maxSteps"]);
  access.call(graph, (g) => g.normalize(text));
}

/**
 * Removes the vertices with phases that are multiples of π/2, by local complementation and
 * pivoting. Those next to a boundary stay, and so do vertices with phase 0 or π that have no
 * neighbor of the same kind.
 *
 * The graph must be in graph-like form. After any error it is as before the whole call.
 */
export function clifford(graph: Graph, options?: SimplifyOptions): GraphLikeReport {
  return removeClifford(graph, options);
}

/** The result of `reduce`. */
export interface ReducedGraph {
  /** The new diagram, in graph-like form. Its IDs are unrelated to those of the given one. */
  readonly graph: Graph;
  /** How often each step was applied. */
  readonly rules: Readonly<Partial<Record<ReduceRule, number>>>;
  readonly stop: "noMatch" | "stepLimit";
  /** Number of phases that are not multiples of π/2. */
  readonly nonCliffordBefore: number;
  readonly nonCliffordAfter: number;
  readonly semantics: "exact" | "notRequested";
}

/**
 * Simplifies a whole diagram into a new one, without changing the given one. The linear map
 * stays the same, including its scalar. All vertices must be at one site, without transports.
 *
 * It needs no particular form and is far faster than `clifford` and `phaseGadgets`, which record
 * each step. The exact comparison is limited to small diagrams; use `notRequested` for others.
 *
 * The result is graph-like. Where a spider has several boundary vertices, spiders with phase 0 are
 * added between them, so a small diagram can grow. `clifford` can remove some of these.
 */
export function reduce(graph: Graph, options: ReduceOptions = {}): ReducedGraph {
  const text = settings(options, ["maxSteps", "maxWork"], ["level"]);
  const level = checkText(options.level ?? "full", "level");
  const result = access.call(graph, (g) => g.simplifyLevel(level, text));
  const handle = result.takeGraph();
  const { rules, ...report } = JSON.parse(result.report()) as Omit<ReducedGraph, "graph" | "rules"> & {
    rules: [ReduceRule, number][];
  };
  result.free();
  if (handle === undefined) throw new GeoZxError("Internal", "no diagram");
  return { graph: access.adopt(handle), rules: Object.fromEntries(rules), ...report };
}

interface RawGadgetStep {
  support: string[];
  removedVertices: string[];
  leaf: string[];
  phasesBefore: [RawPhase, RawPhase];
  phaseAfter: RawPhase;
  scalarBefore: RawScalar;
  scalarAfter: RawScalar;
  factorBefore: RawFactor;
  factorAfter: RawFactor;
}

/**
 * Fuses phase gadgets that act on the same vertices. A phase gadget is a phase on the parity of
 * several vertices: a vertex with one edge, joined to a vertex with phase 0 that is joined to them.
 *
 * The graph must be in graph-like form. After any error it is as before the whole call.
 */
export function phaseGadgets(graph: Graph, options: PhaseGadgetOptions = {}): PhaseGadgetReport {
  const text = settings(options, ["maxVertices", "maxEdges", "maxSteps", "maxWork"]);
  const raw = JSON.parse(access.call(graph, (g) => g.fusePhaseGadgets(text))) as {
    stop: PhaseGadgetReport["stop"];
    steps: RawGadgetStep[];
    semantics: PhaseGadgetReport["semantics"];
  };
  const id = (text: string) => BigInt(text) as VertexId;
  return {
    stop: raw.stop,
    semantics: raw.semantics,
    steps: raw.steps.map((step) => ({
      support: step.support.map(id),
      removedVertices: step.removedVertices.map(id),
      ...(step.leaf[0] !== undefined && { leaf: id(step.leaf[0]) }),
      phasesBefore: [toPhase(step.phasesBefore[0]), toPhase(step.phasesBefore[1])],
      phaseAfter: toPhase(step.phaseAfter),
      scalarBefore: toScalar(step.scalarBefore),
      scalarAfter: toScalar(step.scalarAfter),
      factorBefore: toFactor(step.factorBefore),
      factorAfter: toFactor(step.factorAfter),
    })),
  };
}
