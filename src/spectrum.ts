// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { createPlacedState, type WasmPlacedState } from "./backend/runtime.js";
import { fromWasm, GeoZxError } from "./errors.js";
import { access, floats, type Graph, limitText } from "./graph.js";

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
