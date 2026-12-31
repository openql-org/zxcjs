// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

declare const brand: unique symbol;
type Id<Name extends string> = bigint & { readonly [brand]: Name };

/** ID of a site, meaningful only within its graph. */
export type SiteId = Id<"site">;
/** ID of a vertex, meaningful only within its graph and never reused after removal. */
export type VertexId = Id<"vertex">;
/** ID of an edge. Parallel edges and self-loops each have their own. */
export type EdgeId = Id<"edge">;

export type VertexType = "boundary" | "Z" | "X" | "H" | "identity";

/** `transport` explicitly connects vertices, including those at different sites. */
export type EdgeType = "plain" | "hadamard" | "transport";

/** Exact rational multiple of π: `{ numerator: 1n, denominator: 4n }` is π/4. */
export interface Phase {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

/** Position for display. It is unrelated to sites and does not affect any result. */
export interface LayoutPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * The exact value `(a0 + a1ω + a2ω² + a3ω³) / 2^exponent`, where ω = exp(iπ/4).
 * It is always reduced: values are equal exactly when coefficients and exponents are.
 */
export interface ExactScalar {
  readonly coefficients: readonly [bigint, bigint, bigint, bigint];
  readonly exponent: number;
}

/** The number `√2^sqrt2Power · exp(iπ · phase)`. */
export interface Factor {
  readonly sqrt2Power: bigint;
  readonly phase: Phase;
}

/**
 * The linear map of a diagram, in row-major order: rows are outputs and columns are inputs.
 * The first entry of each boundary list is the most significant bit.
 */
export interface ExactMatrix {
  readonly rows: number;
  readonly columns: number;
  readonly data: readonly ExactScalar[];
}

/** A linear map in floating point, in the order of `ExactMatrix`. */
export interface ApproximateMatrix {
  readonly rows: number;
  readonly columns: number;
  /** The real and the imaginary part of each entry in turn. */
  readonly data: Float64Array;
}

/** Limits of the exact evaluation. Omitted ones take the defaults of `geozx`. */
export interface EvaluationLimits {
  readonly maxEdges?: number;
  readonly maxEntries?: number;
  readonly maxWork?: number;
}

export interface SiteSnapshot {
  readonly id: SiteId;
  readonly coordinates: readonly number[];
}

export interface VertexSnapshot {
  readonly id: VertexId;
  readonly type: VertexType;
  readonly site: SiteId;
  /** Reduced fraction in `[0, 2)`. Only Z and X vertices have one. */
  readonly phase?: Phase;
  readonly layout?: LayoutPoint;
}

export interface EdgeSnapshot {
  readonly id: EdgeId;
  readonly source: VertexId;
  readonly target: VertexId;
  readonly type: EdgeType;
}

/** Copy of a diagram at one moment, for display and inspection. It is not a storage format. */
export interface GraphSnapshot {
  readonly dimension: number;
  /** Part of the scalar of the diagram, which is `scalar` times `factor`. */
  readonly scalar: ExactScalar;
  /** The rest of the scalar. It is 1 unless the product does not fit in `scalar`. */
  readonly factor: Factor;
  readonly sites: readonly SiteSnapshot[];
  readonly vertices: readonly VertexSnapshot[];
  readonly edges: readonly EdgeSnapshot[];
  readonly inputs: readonly VertexId[];
  readonly outputs: readonly VertexId[];
}

/** Estimated realization cost of one diagram, in 64-bit floating point. */
export interface WireCost {
  readonly value: number;
  readonly transportCount: number;
}

/** Names of the rewrite rules, as in `geozx`. */
export type RewriteRule =
  /** Fuses two Z spiders joined by a plain edge and no other one, both without self-loops. */
  | "ZX_Z_FUSION"
  /** Fuses two X spiders joined by a plain edge and no other one, both without self-loops. */
  | "ZX_X_FUSION"
  /** Removes an identity, or a spider with phase 0 and two legs. No leg may be a transport. */
  | "ZX_IDENTITY"
  /** Cancels two H vertices joined by a plain edge. */
  | "ZX_HH"
  /** Removes the two plain edges between a Z and an X spider, both with phase 0. */
  | "ZX_HOPF"
  /** Replaces two Z and two X spiders with phase 0, all connected, by one of each. */
  | "ZX_BIALGEBRA"
  /** Replaces two transports through an `identity` vertex, but not a spider, by a direct one. */
  | "GEO_TRANSPORT_DIRECT"
  /** Turns a transport within one site into a plain edge. */
  | "GEO_TRANSPORT_ID"
  /** Moves a vertex without H edges to another site, when that lowers the transport cost. */
  | "GEO_RELOCATE";

export interface RewriteOptions {
  /**
   * `exact`, the default, compares the linear maps before and after each step, including the
   * scalar, and changes nothing unless they are equal. It fails with `EvaluationLimit` or
   * `UnsupportedPhase` for diagrams that `evaluate` cannot handle; `notRequested` skips the
   * comparison, which the report records.
   */
  readonly verification?: "exact" | "notRequested";
  /** Limits of the exact comparison. */
  readonly limits?: EvaluationLimits;
}

export interface SimplifyOptions extends RewriteOptions {
  /** Largest number of steps. The default is 1000. */
  readonly maxSteps?: number;
}

export interface RuleOptions extends SimplifyOptions {
  /**
   * Largest amount of work of the search for matches, in units of `geozx`. The default is
   * 100,000,000 and the largest value is 4,294,967,295, which a vertex with tens of thousands of
   * edges can use up. `rewrite.findMatches` and `rewrite.apply` do not have this limit.
   * `limits.maxWork` is separate and limits each exact comparison.
   */
  readonly maxWork?: number;
}

/** The cost of one transport as a symbol: the distance between two sites. */
export interface TransportTerm {
  readonly edge: EdgeId;
  readonly sites: readonly [SiteId, SiteId];
}

/** Why a step does not increase the transport cost, also considering rounding errors. */
export type CostRelation =
  /** The transports are the same. */
  | { readonly type: "unchanged" }
  /** A transport within one site, of length 0, was removed. */
  | { readonly type: "zeroLengthRemoval" }
  /** Two transports through the site `via` became a direct one. */
  | { readonly type: "triangleInequality"; readonly via: SiteId }
  /**
   * The transports in `removed` cost at least `beforeLower`, and those in `added` at most
   * `afterUpper`, which is less. Both leave out the unchanged transports.
   */
  | { readonly type: "intervalBound"; readonly beforeLower: number; readonly afterUpper: number };

export interface CostAudit {
  readonly relation: CostRelation;
  /** Transports that the step removed or changed, as they were before it. */
  readonly removed: readonly TransportTerm[];
  /** Transports that the step added or changed, as they are after it. */
  readonly added: readonly TransportTerm[];
}

/** Record of one applied rewrite. The inputs and outputs and their sites never change. */
export interface RewriteReport {
  readonly rule: RewriteRule;
  readonly involvedVertices: readonly VertexId[];
  readonly involvedEdges: readonly EdgeId[];
  readonly removedVertices: readonly VertexId[];
  readonly removedEdges: readonly EdgeId[];
  readonly addedEdges: readonly EdgeId[];
  readonly scalarBefore: ExactScalar;
  readonly scalarAfter: ExactScalar;
  /** The scalars of the diagram are `scalarBefore` and `scalarAfter` times these numbers. */
  readonly factorBefore: Factor;
  readonly factorAfter: Factor;
  readonly cost: CostAudit;
  /** Whether the linear maps before and after were compared and found equal. */
  readonly semantics: "exact" | "notRequested";
  /** Present only when the step relied on a numerical tolerance. */
  readonly numericalTolerance?: string;
}

export interface SimplifyReport {
  readonly steps: readonly RewriteReport[];
  /**
   * `noMatch`: none of the rules applies any more. `stepLimit`: `maxSteps` was reached while a
   * rule still applied. `workLimit`: `maxWork` was used up, so that it is not known whether a rule
   * still applies. The steps up to then are kept. Another call starts the search again and may
   * make no step, so raise `maxWork` instead of repeating the call.
   */
  readonly stop: "noMatch" | "stepLimit" | "workLimit";
}

export interface GraphLikeOptions extends RewriteOptions {
  /** Largest number of vertices at any time. The default is 256. */
  readonly maxVertices?: number;
  /** Largest number of edges at any time. The default is 4096. */
  readonly maxEdges?: number;
  /** Largest number of steps, beyond which it fails. The default is 10,000. */
  readonly maxSteps?: number;
}

/** Record of one local complementation, which removes one vertex, or pivot, which removes two. */
export interface GraphLikeStep {
  readonly removedVertices: readonly VertexId[];
  readonly scalarBefore: ExactScalar;
  readonly scalarAfter: ExactScalar;
  /** The scalars of the diagram are `scalarBefore` and `scalarAfter` times these numbers. */
  readonly factorBefore: Factor;
  readonly factorAfter: Factor;
  readonly semantics: "exact" | "notRequested";
}

export interface GraphLikeReport {
  readonly steps: readonly GraphLikeStep[];
  readonly stop: "noMatch" | "stepLimit";
}

export interface ReduceOptions extends RewriteOptions {
  /**
   * What may be removed besides vertices whose phases are multiples of π/2 and that are not next
   * to a boundary, before spiders are added there:
   *
   * - `interior`: nothing.
   * - `clifford`: also vertices with phase 0 or π next to one at a boundary with such a phase.
   * - `full`, the default: also all others with phase 0 or π, by moving phases into phase gadgets,
   *   and phase gadgets that act on the same vertices as another one.
   * - `thirdOrder`: also phases that are multiples of π/4 by identities between many of them, which
   *   can leave fewer such phases. Circuits can often not be extracted from the result.
   */
  readonly level?: "interior" | "clifford" | "full" | "thirdOrder";
  /** Largest number of steps, after which it stops. By default there is no limit. */
  readonly maxSteps?: number;
  /** Largest amount of work, in units of `geozx`. The default is 1,000,000,000. */
  readonly maxWork?: number;
}

/** Names of the steps of `simplify.reduce`. */
export type ReduceRule =
  /** Removes a vertex without edges, which is a number. */
  | "isolated"
  /** Removes a vertex with phase ±π/2. */
  | "localComplement"
  /** Removes two neighbors with phase 0 or π. */
  | "pivot"
  /** Removes a vertex with phase 0 and two edges. */
  | "identity"
  /** Changes a phase gadget with phase π at its center into one with phase 0. */
  | "axelSign"
  /** Removes a phase gadget on at most one vertex. */
  | "absorb"
  /** Fuses two phase gadgets on the same vertices. */
  | "fusion"
  /** Moves a phase into a phase gadget, and pivots. */
  | "pivotGadget"
  /** Separates a vertex from its boundary, and pivots. */
  | "pivotBoundary"
  /** Replaces all phases by an equal sum with fewer phases that are not multiples of π/2. */
  | "thirdOrder";

export interface PhaseGadgetOptions extends RewriteOptions {
  /** Largest number of vertices. The default is 256. */
  readonly maxVertices?: number;
  /** Largest number of edges. The default is 4096. */
  readonly maxEdges?: number;
  /** Largest number of steps, after which it stops. The default is 10,000. */
  readonly maxSteps?: number;
  /** Largest amount of work, in units of `geozx`. The default is 10,000,000. */
  readonly maxWork?: number;
}

/** Record of the fusion of two phase gadgets. */
export interface PhaseGadgetStep {
  /** The vertices whose parity the phase depends on. */
  readonly support: readonly VertexId[];
  readonly removedVertices: readonly VertexId[];
  /** The vertex that holds the new phase. It is absent when the phases cancel. */
  readonly leaf?: VertexId;
  readonly phasesBefore: readonly [Phase, Phase];
  readonly phaseAfter: Phase;
  readonly scalarBefore: ExactScalar;
  readonly scalarAfter: ExactScalar;
  /** The scalars of the diagram are `scalarBefore` and `scalarAfter` times these numbers. */
  readonly factorBefore: Factor;
  readonly factorAfter: Factor;
}

export interface PhaseGadgetReport {
  readonly steps: readonly PhaseGadgetStep[];
  readonly stop: "noMatch" | "stepLimit";
  /** Whether the linear maps before the first and after the last step were found equal. */
  readonly semantics: "exact" | "notRequested";
}
