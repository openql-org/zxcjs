// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import type { CoreErrorCode } from "./errors.js";
import { access, float, type Graph, limitArguments, text as checkText, u32 } from "./graph.js";
import { checkOptions } from "./options.js";
import { matchHandle, type RawReport, type RewriteMatch, toReport } from "./records.js";
import type { EvaluationLimits, RewriteReport, RewriteRule, WireCost } from "./types.js";

/**
 * Costs count as equal when they differ by at most
 * `absolute + relative · max(before, after)`. It is not a bound on rounding errors.
 */
export interface Tolerance {
  readonly absolute: number;
  readonly relative: number;
}

export interface CostOptions {
  /** The default is 1e-12 for both parts. */
  readonly tolerance?: Tolerance;
}

export interface CompareOptions extends CostOptions {
  /** Limits of the exact comparison of the linear maps. */
  readonly limits?: EvaluationLimits;
}

export interface DirectedSimplifyOptions extends CompareOptions {
  /** Largest number of steps. The default is 1000. */
  readonly maxSteps?: number;
}

export type SemanticRelation =
  /** The linear maps are equal, including the scalar. */
  | { readonly relation: "equal" }
  | { readonly relation: "different" }
  /** The maps could not be computed. `reason` is `EvaluationLimit`, for example. */
  | { readonly relation: "unknown"; readonly reason: CoreErrorCode };

/** Transport costs of two diagrams, in 64-bit floating point. */
export interface CostComparison {
  readonly before: WireCost;
  readonly after: WireCost;
  /** The cost after minus the cost before. */
  readonly delta: number;
  /** The difference up to which the costs count as equal. */
  readonly tolerance: number;
  readonly ordering: "estimatedDecrease" | "withinTolerance" | "estimatedIncrease";
}

export interface Comparison {
  readonly semantics: SemanticRelation;
  readonly costs: CostComparison;
  /**
   * Estimated increase of the cost, or 0 if it does not increase, for equal linear maps;
   * `Infinity` for different ones. Absent when their relation is unknown.
   */
  readonly distance?: number;
}

/** Record of a step that does not increase the transport cost. */
export interface DirectedRewriteReport {
  /** `cost.relation` tells why the cost does not increase. */
  readonly rewrite: RewriteReport;
  /** Costs of the whole diagram. They do not decide whether the step is allowed. */
  readonly costs: CostComparison;
}

export interface DirectedSimplifyReport {
  readonly steps: readonly DirectedRewriteReport[];
  /** As in `SimplifyReport`. */
  readonly stop: "noMatch" | "stepLimit";
}

/** The tolerance, after checking the names of all options. */
function toleranceArgument<Options extends CostOptions>(
  options: Options,
  others: readonly (keyof Options)[] = [],
): Float64Array {
  checkOptions<Options>(options, ["tolerance", ...others]);
  const { tolerance } = options;
  if (tolerance === undefined) return new Float64Array();
  checkOptions(tolerance, ["absolute", "relative"]);
  return Float64Array.of(
    float(tolerance.absolute, "tolerance.absolute"),
    float(tolerance.relative, "tolerance.relative"),
  );
}

interface RawStep {
  rewrite: RawReport;
  costs: CostComparison;
}

function toStep({ rewrite, costs }: RawStep): DirectedRewriteReport {
  return { rewrite: toReport(rewrite), costs };
}

/**
 * Compares the linear maps of two diagrams exactly, including the scalar.
 *
 * Both diagrams must have the same dimension, and boundaries at the same sites in the same order;
 * otherwise `BoundaryTypeMismatch` is thrown. Sites are the same when both ID and coordinates are.
 */
export function semanticEqual(
  before: Graph,
  after: Graph,
  limits: EvaluationLimits = {},
): SemanticRelation {
  const values = limitArguments(limits);
  const json = access.pair(before, after, (a, b) => a.semanticEqual(b, ...values));
  return JSON.parse(json) as SemanticRelation;
}

/** Compares the transport costs of two diagrams, whether or not their linear maps are equal. */
export function compareCosts(
  before: Graph,
  after: Graph,
  options: CostOptions = {},
): CostComparison {
  const tolerance = toleranceArgument(options);
  const json = access.pair(before, after, (a, b) => a.compareCosts(b, tolerance));
  return JSON.parse(json) as CostComparison;
}

/**
 * Compares both the linear maps, as `semanticEqual`, and the transport costs. A distance of 0 does
 * not mean that rewrite rules lead from one diagram to the other.
 */
export function compare(before: Graph, after: Graph, options: CompareOptions = {}): Comparison {
  const [tolerance, limits] = [toleranceArgument(options, ["limits"]), limitArguments(options.limits)];
  const json = access.pair(before, after, (a, b) => a.compare(b, tolerance, ...limits));
  const { distance, ...rest } = JSON.parse(json) as Omit<Comparison, "distance"> & {
    distance: number | "infinite" | null;
  };
  if (distance === null) return rest;
  return { ...rest, distance: distance === "infinite" ? Infinity : distance };
}

/**
 * Applies a match as `rewrite.apply` does, and also records the transport costs of the diagram.
 *
 * The linear maps before and after are always compared exactly, and the step needs a reason why
 * the cost does not increase, which does not depend on the tolerance. After any error the graph is
 * as before.
 */
export function apply(
  graph: Graph,
  match: RewriteMatch,
  options: CompareOptions = {},
): DirectedRewriteReport {
  const handle = matchHandle(graph, match);
  const [tolerance, limits] = [toleranceArgument(options, ["limits"]), limitArguments(options.limits)];
  const json = access.call(graph, (g) => g.applyNonIncreasing(handle, tolerance, ...limits));
  return toStep(JSON.parse(json) as RawStep);
}

/**
 * Applies the given rules as `rewrite.run` does, with the checks and records of `apply`. After any
 * error the graph is as before the whole call.
 */
export function run(
  graph: Graph,
  rules: readonly RewriteRule[],
  options: DirectedSimplifyOptions = {},
): DirectedSimplifyReport {
  const maxSteps = u32(options.maxSteps ?? 1000, "maxSteps");
  const [tolerance, limits] = [toleranceArgument(options, ["limits", "maxSteps"]), limitArguments(options.limits)];
  const names = Array.from(rules, (rule) => checkText(rule, "rule"));
  const json = access.call(graph, (g) =>
    g.simplifyNonIncreasing(names, maxSteps, tolerance, ...limits),
  );
  const raw = JSON.parse(json) as { stop: DirectedSimplifyReport["stop"]; steps: RawStep[] };
  return { stop: raw.stop, steps: raw.steps.map(toStep) };
}
