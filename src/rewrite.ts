// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import {
  access,
  checkId,
  type Graph,
  limitArguments,
  settings,
  text as checkText,
  u32,
  verifies,
} from "./graph.js";
import { checkOptions } from "./options.js";
import {
  matchHandle,
  type RawReport,
  type RawStep,
  RewriteMatch,
  toReduction,
  toReport,
  toStep,
} from "./records.js";
import type {
  GraphLikeReport,
  GraphLikeStep,
  RewriteOptions,
  RewriteReport,
  RewriteRule,
  RuleOptions,
  SimplifyOptions,
  SimplifyReport,
  VertexId,
} from "./types.js";

export { RewriteMatch };

/** Rules of the ordinary ZX-calculus. */
export const ZX_RULES: readonly RewriteRule[] = Object.freeze([
  "ZX_Z_FUSION",
  "ZX_X_FUSION",
  "ZX_IDENTITY",
  "ZX_HH",
  "ZX_HOPF",
  "ZX_BIALGEBRA",
] as const);

/** Rules that remove or shorten transports, or lower their total cost. */
export const GEOMETRIC_RULES: readonly RewriteRule[] = Object.freeze([
  "GEO_TRANSPORT_DIRECT",
  "GEO_TRANSPORT_ID",
  "GEO_RELOCATE",
] as const);

const DEFAULT_MAX_STEPS = 1000;

/** Lists the places where a rule applies, in ascending ID order. The graph is not changed. */
export function findMatches(graph: Graph, rule: RewriteRule): RewriteMatch[] {
  checkText(rule, "rule");
  const handles = access.call(graph, (g) => g.findMatches(rule));
  return handles.map((handle) => new RewriteMatch(rule, graph, handle));
}

/**
 * Applies a match to the graph it was found in and returns a record of the change.
 *
 * The match is checked again first: when its surroundings have changed, `StaleRewriteMatch` is
 * thrown. After any error the graph is as before.
 */
export function apply(
  graph: Graph,
  match: RewriteMatch,
  options: RewriteOptions = {},
): RewriteReport {
  const handle = matchHandle(graph, match);
  checkOptions(options, ["verification", "limits"]);
  const exact = verifies(options);
  const limits = limitArguments(options.limits);
  const json = access.call(graph, (g) => g.applyMatch(handle, exact, ...limits));
  return toReport(JSON.parse(json) as RawReport);
}

/**
 * Applies the given rules repeatedly until none applies or `maxSteps` or `maxWork` is reached.
 * Earlier rules go first, then lower IDs. After any error the graph is as before the whole call.
 */
export function run(
  graph: Graph,
  rules: readonly RewriteRule[],
  options: RuleOptions = {},
): SimplifyReport {
  const maxSteps = u32(options.maxSteps ?? DEFAULT_MAX_STEPS, "maxSteps");
  checkOptions(options, ["verification", "limits", "maxSteps", "maxWork"]);
  const exact = verifies(options);
  const limits = limitArguments(options.limits);
  const { maxWork } = options;
  const work = maxWork === undefined ? undefined : u32(maxWork, "maxWork");
  const names = Array.from(rules, (rule) => checkText(rule, "rule"));
  const json = access.call(graph, (g) => g.simplify(names, maxSteps, work, exact, ...limits));
  const raw = JSON.parse(json) as { stop: SimplifyReport["stop"]; steps: RawReport[] };
  return { stop: raw.stop, steps: raw.steps.map(toReport) };
}

/**
 * Removes a vertex with phase ±π/2 by complementing the edges among its neighbors.
 *
 * The graph must have the form that `simplify.graphLike` gives, and the vertex must not be next
 * to a boundary. After any error the graph is as before.
 */
export function localComplement(
  graph: Graph,
  vertex: VertexId,
  options: RewriteOptions = {},
): GraphLikeStep {
  checkId(vertex, "vertex");
  const text = settings(options, []);
  return toStep(JSON.parse(access.call(graph, (g) => g.localComplement(vertex, text))) as RawStep);
}

/**
 * Removes two neighboring vertices, each with phase 0 or π.
 *
 * The graph must have the form that `simplify.graphLike` gives, and neither vertex may be next
 * to a boundary. After any error the graph is as before.
 */
export function pivot(
  graph: Graph,
  first: VertexId,
  second: VertexId,
  options: RewriteOptions = {},
): GraphLikeStep {
  checkId(first, "first");
  checkId(second, "second");
  const text = settings(options, []);
  return toStep(JSON.parse(access.call(graph, (g) => g.pivot(first, second, text))) as RawStep);
}

/** Applies `localComplement` and `pivot` until neither applies or `maxSteps` is reached. */
export function reduce(graph: Graph, options: SimplifyOptions = {}): GraphLikeReport {
  const maxSteps = u32(options.maxSteps ?? DEFAULT_MAX_STEPS, "maxSteps");
  const text = settings(options, [], ["maxSteps"]);
  return toReduction(access.call(graph, (g) => g.reduce(maxSteps, text)));
}
