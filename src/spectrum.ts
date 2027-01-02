// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { createLabels, createPlacedState, type WasmLabels, type WasmPlacedState } from "./backend/runtime.js";
import { fromWasm, GeoZxError } from "./errors.js";
import { access, decimal, floats, type Graph, limitText, u32 } from "./graph.js";
import { checkOptions } from "./options.js";
import type { ExactScalar } from "./types.js";

export interface RankOptions {
  /** Largest number of entries of a matrix. The default is 1,000,000. */
  readonly maxEntries?: number;
  /** Largest amount of work for one rank, in units of `geozx`. The default is 10,000,000. */
  readonly maxWork?: number;
}

export interface ProjectionOptions extends RankOptions {
  /** Largest number of tensor factors. The default is 64. */
  readonly maxFactors?: number;
  /** Largest dimension of the space. The default is 64. */
  readonly maxDimension?: number;
  /** Largest number of directions. The default is 65,536. */
  readonly maxDirections?: number;
  /** Largest number of cuts, counting all directions. The default is 262,144. */
  readonly maxCutEvaluations?: number;
}

export interface EstimateOptions extends ProjectionOptions {
  /** Directions of the coarser of the two grids used in dimension 2. The default is 256. */
  readonly planarDirections?: number;
  /** Samples used in dimension 3 and above. The default is 4096. */
  readonly gaussianSamples?: number;
  /** Seed of the samples, from 0 to 2^64 - 1. The default is 0. */
  readonly seed?: bigint;
}

/** An estimate in 64-bit floating point, and the method that gave it. */
export type SpectrumEstimate = { readonly value: number } & (
  | { readonly method: "zeroDimensional" }
  | { readonly method: "line" }
  | {
      readonly method: "planarMidpoint";
      readonly directions: number;
      /** Difference from the coarser grid. It is a diagnostic, not a bound on the error. */
      readonly refinementDifference: number;
    }
  | {
      readonly method: "gaussianMonteCarlo";
      readonly seed: bigint;
      readonly samples: number;
      readonly sampleVariance: number;
      /** Statistical error of the mean. It is not a bound on the error. */
      readonly standardError: number;
    }
);

const RANK_LIMITS = ["maxEntries", "maxWork"] as const;
const PROJECTION_LIMITS = [
  ...RANK_LIMITS,
  "maxFactors",
  "maxDimension",
  "maxDirections",
  "maxCutEvaluations",
] as const;
const ESTIMATE_LIMITS = [...PROJECTION_LIMITS, "planarDirections", "gaussianSamples"] as const;

function invalid(detail: string): GeoZxError {
  return new GeoZxError("InvalidArgument", detail);
}

function bits(values: readonly boolean[]): Uint8Array {
  return Uint8Array.from(values, (value) => {
    if (typeof value !== "boolean") throw invalid("a side must be a boolean");
    return value ? 1 : 0;
  });
}

function checkSeed(seed: bigint | undefined): bigint | undefined {
  if (seed !== undefined && (typeof seed !== "bigint" || seed < 0n || seed >= 1n << 64n)) {
    throw invalid("seed must be a bigint from 0 to 2^64 - 1");
  }
  return seed;
}

/**
 * A quantum state whose tensor factors have positions. It lives in WASM memory: call `dispose()`
 * when done, or declare it with `using`.
 */
export class PlacedState {
  /** Number of tensor factors, each of which is a qubit. */
  readonly factors: number;
  readonly dimension: number;
  #handle: WasmPlacedState | undefined;

  /** @internal */
  constructor(handle: WasmPlacedState) {
    this.factors = handle.factors();
    this.dimension = handle.dimension();
    this.#handle = handle;
  }

  #call<T>(operation: (handle: WasmPlacedState) => T): T {
    if (this.#handle === undefined) {
      throw new GeoZxError("Disposed", "this state has been disposed");
    }
    try {
      return operation(this.#handle);
    } catch (thrown) {
      throw fromWasm(thrown);
    }
  }

  /**
   * The base-2 logarithm of the rank of the state as a matrix from the factors where `side` is
   * false to those where it is true. It is exact, and always an integer for these states.
   */
  log2CutRank(side: readonly boolean[], options: RankOptions = {}): number {
    const [flags, text] = [bits(side), limitText(options, RANK_LIMITS)];
    return this.#call((s) => s.log2CutRank(flags, text));
  }

  /**
   * Moves a cut along a direction, and integrates `log2CutRank` over its position. The direction
   * need not have length 1. The ranks are exact, and the lengths are floating-point numbers.
   */
  projectionIntegral(direction: readonly number[], options: ProjectionOptions = {}): number {
    const [vector, text] = [floats(direction, "direction"), limitText(options, PROJECTION_LIMITS)];
    return this.#call((s) => s.projectionIntegral(vector, text));
  }

  /**
   * Estimates the geometric cut-rank functional: 0 in dimension 0, the integral along the line in
   * dimension 1, π/2 times the mean over all directions in dimension 2, and √(π/2) times the mean
   * over normally distributed directions above that.
   *
   * It describes the state and its placement, not a diagram. It is neither a proven lower bound
   * nor the smallest transport cost.
   */
  estimate(options: EstimateOptions = {}): SpectrumEstimate {
    const [seed, text] = [checkSeed(options.seed), limitText(options, ESTIMATE_LIMITS, ["seed"])];
    const raw = JSON.parse(this.#call((s) => s.estimate(seed, text))) as SpectrumEstimate & {
      seed?: string;
    };
    return (
      raw.seed === undefined ? raw : { ...raw, seed: BigInt(raw.seed) }
    ) as SpectrumEstimate;
  }

  dispose(): void {
    this.#handle?.free();
    this.#handle = undefined;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/** An index that takes the values 0 to `dimension - 1` and is shared by tensor factors. */
export interface SharedLabel {
  readonly dimension: number;
  /** The points that hold a copy, as positions in the list of points. Two points give a wire. */
  readonly points: readonly number[];
}

export interface TwoErrorOptions {
  /** Largest number of entries of the product. The default is 4096. */
  readonly maxEntries?: number;
}

/**
 * The sizes of the errors in Y = Z + G + E, and what they leave of the cut ranks. The bits are
 * exact. The other numbers are rounded, so they are estimates and not proven bounds.
 */
export interface TwoErrorBound {
  /** The least b such that the entries of 2^b · Z are integers. */
  readonly denominatorBits: number;
  /**
   * The greatest q such that the entries of G are multiples of 2^q, or 0 if they are not
   * integers. Absent if G is zero.
   */
  readonly divisibilityBits?: number;
  /** The sum of the squares of the entries of E, divided by that of Y. */
  readonly errorRatioSquared: number;
  /**
   * A number k such that across every cut the rank of Z is at least k times that of Y. With
   * x² = `errorRatioSquared` < 1 it is (1 - x²)(q - log2(1 + x/√(1 - x²)))/(q + b), or 1 - x² if G
   * is zero. It is 0 if the errors are too large for a statement.
   */
  readonly retainedRankRatio: number;
  /**
   * A lower bound for the geometric cut-rank functional of Z, which `PlacedState.estimate`
   * describes. It can be negative. Absent if `retainedRankRatio` is 0, and above dimension 2.
   */
  readonly functionalLowerBound?: number;
}

/**
 * The tensor product Y of shared labels: each is the sum of e_j ⊗ … ⊗ e_j over its values j, with
 * one factor at each of its points.
 *
 * The axes follow the labels, and the points of each label. The entries are in row-major order, so
 * the first axis is the most significant. For labels of dimension 2 this is the order of
 * `Graph.evaluate` for a diagram whose outputs are the axes.
 */
export class LabelProduct {
  readonly labels: readonly SharedLabel[];
  /** The coordinates of each point. */
  readonly points: readonly (readonly number[])[];

  constructor(labels: readonly SharedLabel[], points: readonly (readonly number[])[]) {
    for (const label of labels) checkOptions(label, ["dimension", "points"]);
    this.labels = labels.map(({ dimension, points: own }) => ({
      dimension: u32(dimension, "dimension"),
      points: Array.from(own, (point) => u32(point, "point")),
    }));
    this.points = points.map((point) => Array.from(floats(point, "coordinate")));
    this.#call(() => {});
  }

  #call<T>(operation: (labels: WasmLabels) => T): T {
    const dimension = this.points[0]?.length ?? 0;
    if (this.points.some((point) => point.length !== dimension)) {
      throw invalid("points of different dimensions");
    }
    let handle: WasmLabels | undefined;
    try {
      handle = createLabels(
        Uint32Array.from(this.labels, (label) => label.dimension),
        Uint32Array.from(this.labels, (label) => label.points.length),
        Uint32Array.from(this.labels.flatMap((label) => label.points)),
        this.points.length,
        dimension,
        Float64Array.from(this.points.flat()),
      );
      return operation(handle);
    } catch (thrown) {
      throw fromWasm(thrown);
    } finally {
      handle?.free();
    }
  }

  /**
   * The rank of Y as a matrix from the points where `side` is false to those where it is true:
   * the product of the dimensions of the labels with points on both sides. It is exact.
   */
  cutRank(side: readonly boolean[]): number {
    const flags = bits(side);
    if (flags.length !== this.points.length) throw invalid("each point needs one side");
    return this.#call((labels) => labels.cutRank(flags));
  }

  /**
   * The sum over the labels of half the perimeter of the convex hull of their points times
   * log2(dimension), in floating point. For a wire, the first factor is its length. In dimensions 1
   * and 2 the sum equals the geometric cut-rank functional of Y. Above dimension 2, a label can
   * have at most two different points.
   */
  weightedLength(): number {
    return this.#call((labels) => labels.weightedLength());
  }

  /**
   * Bounds the cut ranks of a tensor Z near Y. The difference Y - Z consists of a part G, which is
   * small in the sense that a large power of 2 divides it, and a rest E, which is small in size.
   *
   * `main` and `divisible` are the entries of Z and G, in the order of the axes. They must be
   * rational, and an integer can be a `bigint`. Scalars that a diagram keeps in `factor` are not
   * part of its entries.
   */
  twoErrorBound(
    main: readonly (ExactScalar | bigint)[],
    divisible: readonly (ExactScalar | bigint)[],
    options: TwoErrorOptions = {},
  ): TwoErrorBound {
    const text = limitText(options, ["maxEntries"]);
    const [z, g] = [entryText(main), entryText(divisible)];
    return JSON.parse(this.#call((labels) => labels.twoErrorBound(z, g, text))) as TwoErrorBound;
  }
}

function entryText(entries: readonly (ExactScalar | bigint)[]): string {
  const items = Array.from(entries, (entry) => {
    if (typeof entry === "bigint") return `${entry},0,0,0,0;`;
    const { coefficients, exponent } = entry;
    const numbers = Array.from(coefficients, (c) => decimal(c, "coefficient"));
    return `${numbers.join()},${u32(exponent, "exponent")};`;
  });
  return items.join("");
}

/**
 * The state of a diagram without inputs, with each factor at the site of its output.
 *
 * It must be a graph state, in which qubits may be copied: a nonzero diagram of Z spiders,
 * identities, H and transports, where H joins only spiders that lead to an output. Phases of
 * those spiders are allowed. Other diagrams, such as those with X spiders, give
 * `InvalidGraphState`.
 */
export function fromGraph(graph: Graph, options: RankOptions = {}): PlacedState {
  const text = limitText(options, RANK_LIMITS);
  return new PlacedState(access.call(graph, (g) => g.placedState(text)));
}

function create(
  family: "graph" | "css",
  matrix: readonly (readonly number[])[],
  points: readonly (readonly number[])[] | undefined,
  options: RankOptions,
): PlacedState {
  const columns = matrix[0]?.length ?? points?.length ?? 0;
  if (matrix.some((row) => row.length !== columns)) throw invalid("rows of different lengths");
  const entries = Uint8Array.from(matrix.flat(), (entry) => {
    if (entry !== 0 && entry !== 1) throw invalid("an entry must be 0 or 1");
    return entry;
  });
  const dimension = points?.[0]?.length ?? 0;
  if (points && points.length !== columns) throw invalid("each factor needs one point");
  if (points?.some((point) => point.length !== dimension)) {
    throw invalid("points of different dimensions");
  }
  const coordinates = floats(points?.flat() ?? [], "coordinate");
  const text = limitText(options, RANK_LIMITS);
  try {
    return new PlacedState(
      createPlacedState(family, matrix.length, columns, entries, dimension, coordinates, text),
    );
  } catch (thrown) {
    throw fromWasm(thrown);
  }
}

/**
 * The graph state of a symmetric matrix of 0 and 1 with a zero diagonal: every qubit starts in
 * |0⟩ + |1⟩, and a CZ joins each pair with the entry 1.
 *
 * `points` holds one position per qubit. Without it, the dimension is 0.
 */
export function graphState(
  adjacency: readonly (readonly number[])[],
  points?: readonly (readonly number[])[],
  options: RankOptions = {},
): PlacedState {
  return create("graph", adjacency, points, options);
}

/**
 * The sum of the basis states that are combinations modulo 2 of the rows of `generator`, which
 * must be independent. `points` is as in `graphState`.
 */
export function cssState(
  generator: readonly (readonly number[])[],
  points?: readonly (readonly number[])[],
  options: RankOptions = {},
): PlacedState {
  return create("css", generator, points, options);
}
