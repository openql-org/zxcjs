// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import type { WasmMatch } from "./backend/runtime.js";
import { GeoZxError } from "./errors.js";
import { type Graph, type RawFactor, type RawScalar, toFactor, toScalar } from "./graph.js";
import type {
  CostRelation,
  EdgeId,
  GraphLikeReport,
  GraphLikeStep,
  RewriteReport,
  RewriteRule,
  SiteId,
  TransportTerm,
  VertexId,
} from "./types.js";

interface MatchState {
  readonly graph: Graph;
  handle: WasmMatch | undefined;
}
const states = new WeakMap<RewriteMatch, MatchState>();

/**
 * A place where a rule applies, found by `findMatches`.
 *
 * It holds a little WASM memory, which is freed with `dispose()` or, at some later time, by
 * garbage collection.
 */
export class RewriteMatch {
  readonly rule: RewriteRule;
  /** Vertices the rule looks at. */
  readonly vertices: readonly VertexId[];
  /** All edges at those vertices. */
  readonly edges: readonly EdgeId[];

  /** @internal */
  constructor(rule: RewriteRule, graph: Graph, handle: WasmMatch) {
    this.rule = rule;
    this.vertices = Array.from(handle.vertices()) as VertexId[];
    this.edges = Array.from(handle.edges()) as EdgeId[];
    states.set(this, { graph, handle });
  }

  dispose(): void {
    const state = states.get(this) as MatchState;
    state.handle?.free();
    state.handle = undefined;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

type RawTerm = [string, string, string];

export interface RawReport {
  rule: RewriteRule;
  involvedVertices: string[];
  involvedEdges: string[];
  removedVertices: string[];
  removedEdges: string[];
  addedEdges: string[];
  scalarBefore: RawScalar;
  scalarAfter: RawScalar;
  factorBefore: RawFactor;
  factorAfter: RawFactor;
  relation: { type: CostRelation["type"]; via?: string };
  removedTerms: RawTerm[];
  addedTerms: RawTerm[];
  semantics: RewriteReport["semantics"];
  numericalTolerance: string | null;
}

const vertexIds = (list: string[]) => list.map((id) => BigInt(id) as VertexId);
const edgeIds = (list: string[]) => list.map((id) => BigInt(id) as EdgeId);
const siteId = (id: string) => BigInt(id) as SiteId;

function toTerm([edge, a, b]: RawTerm): TransportTerm {
  return { edge: BigInt(edge) as EdgeId, sites: [siteId(a), siteId(b)] };
}

export function toReport(raw: RawReport): RewriteReport {
  const { via, ...relation } = raw.relation;
  return {
    rule: raw.rule,
    involvedVertices: vertexIds(raw.involvedVertices),
    involvedEdges: edgeIds(raw.involvedEdges),
    removedVertices: vertexIds(raw.removedVertices),
    removedEdges: edgeIds(raw.removedEdges),
    addedEdges: edgeIds(raw.addedEdges),
    scalarBefore: toScalar(raw.scalarBefore),
    scalarAfter: toScalar(raw.scalarAfter),
    factorBefore: toFactor(raw.factorBefore),
    factorAfter: toFactor(raw.factorAfter),
    cost: {
      relation: { ...relation, ...(via !== undefined && { via: siteId(via) }) } as CostRelation,
      removed: raw.removedTerms.map(toTerm),
      added: raw.addedTerms.map(toTerm),
    },
    semantics: raw.semantics,
    ...(raw.numericalTolerance !== null && { numericalTolerance: raw.numericalTolerance }),
  };
}

/** The match in WASM memory, which must have been found in this graph. */
export function matchHandle(graph: Graph, match: RewriteMatch): WasmMatch {
  const state = states.get(match);
  if (state?.graph !== graph) {
    throw new GeoZxError("InvalidArgument", "the match was not found in this graph");
  }
  if (state.handle === undefined) {
    throw new GeoZxError("Disposed", "this match has been disposed");
  }
  return state.handle;
}

export interface RawStep {
  removedVertices: string[];
  scalarBefore: RawScalar;
  scalarAfter: RawScalar;
  factorBefore: RawFactor;
  factorAfter: RawFactor;
  semantics: GraphLikeStep["semantics"];
}

export function toStep(raw: RawStep): GraphLikeStep {
  return {
    removedVertices: vertexIds(raw.removedVertices),
    scalarBefore: toScalar(raw.scalarBefore),
    scalarAfter: toScalar(raw.scalarAfter),
    factorBefore: toFactor(raw.factorBefore),
    factorAfter: toFactor(raw.factorAfter),
    semantics: raw.semantics,
  };
}

/** Reads the record of a run of `localComplement` and `pivot`. */
export function toReduction(json: string): GraphLikeReport {
  const raw = JSON.parse(json) as { stop: GraphLikeReport["stop"]; steps: RawStep[] };
  return { stop: raw.stop, steps: raw.steps.map(toStep) };
}
