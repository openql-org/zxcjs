// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Products of shared labels and the two-error bound. The expected values come from the
// definitions, with tensors and ranks computed here in exact integers.
import { beforeAll, describe, expect, it } from "vitest";
import { type ExactScalar, Graph, init, spectrum } from "../src/node.js";
import { expectCode, phase, random } from "./helpers.js";

beforeAll(() => init());

const { LabelProduct } = spectrum;
const TRIANGLE = [[0, 0], [1, 0], [0.5, Math.sqrt(0.75)]];
const SQUARE = [[0, 0], [1, 0], [1, 1], [0, 1]];
const label = (dimension: number, ...points: number[]) => ({ dimension, points });
const dyadic = (numerator: bigint, exponent: number): ExactScalar => ({
  coefficients: [numerator, 0n, 0n, 0n],
  exponent,
});

interface Axis {
  readonly dimension: number;
  readonly label: number;
  readonly point: number;
}
const axesOf = (labels: readonly spectrum.SharedLabel[]): Axis[] =>
  labels.flatMap(({ dimension, points }, k) => points.map((point) => ({ dimension, label: k, point })));

/** All index tuples of the axes, in row-major order. */
function indices(axes: readonly Axis[]): number[][] {
  let list: number[][] = [[]];
  for (const { dimension } of axes) {
    list = list.flatMap((head) => Array.from({ length: dimension }, (_, j) => [...head, j]));
  }
  return list;
}

/** The entry is 1 if all axes of each label have the same index, and 0 otherwise. */
function entries(axes: readonly Axis[]): bigint[] {
  const same = (index: number[]) =>
    axes.every((a, i) => axes.every((b, j) => a.label !== b.label || index[i] === index[j]));
  return indices(axes).map((index) => (same(index) ? 1n : 0n));
}

/** The rank of integer entries between the points on the two sides, by exact elimination. */
function rankAcross(axes: readonly Axis[], data: readonly bigint[], side: readonly boolean[]): number {
  const rows = new Map<string, Map<string, bigint>>();
  const part = (index: number[], of: boolean) =>
    index.filter((_, i) => side[(axes[i] as Axis).point] === of).join();
  indices(axes).forEach((index, at) => {
    const row = rows.get(part(index, true)) ?? new Map<string, bigint>();
    row.set(part(index, false), data[at] as bigint);
    rows.set(part(index, true), row);
  });
  const columns = [...new Set(indices(axes).map((index) => part(index, false)))];
  let matrix = [...rows.values()].map((row) => columns.map((c) => row.get(c) as bigint));
  let rank = 0;
  columns.forEach((_, c) => {
    const pivot = matrix.find((row) => row[c] !== 0n);
    if (!pivot) return;
    rank += 1;
    const p = pivot[c] as bigint;
    matrix = matrix.filter((row) => row !== pivot).map((row) => {
      const factor = row[c] as bigint;
      return row.map((x, k) => x * p - (pivot[k] as bigint) * factor);
    });
  });
  return rank;
}

const sides = (points: number) =>
  Array.from({ length: 2 ** points }, (_, bits) => Array.from({ length: points }, (_, i) => Boolean((bits >> i) & 1)));

const EXAMPLES: [readonly spectrum.SharedLabel[], number[][], number][] = [
  [[label(2, 0, 1, 2)], TRIANGLE, 1.5],
  [[label(2, 0, 1, 2, 3)], SQUARE, 2],
  [[label(8, 0, 1)], [[0, 0], [3, 4]], 15],
  [[label(3, 0, 2), label(2, 0, 1, 2)], TRIANGLE, Math.log2(3) + 1.5],
  [[label(2, 0, 1), label(2, 1, 2), label(2, 2)], [[0], [1], [4]], 4],
  [[label(2, 0, 0, 1), label(1, 0, 1)], [[1, 1], [1, 3]], 2],
  [[label(2, 0, 1)], [[0, 0, 0], [2, 3, 6]], 7],
  [[label(2, 0, 1, 2)], [[], [], []], 0],
  [[], [], 0],
];

describe("products of shared labels", () => {
  it.each(EXAMPLES)("have the ranks and the length of their definition (%#)", (labels, points, length) => {
    const product = new LabelProduct(labels, points);
    expect(product.labels).toEqual(labels);
    expect(product.points).toEqual(points);
    expect(product.weightedLength()).toBeCloseTo(length, 12);
    const axes = axesOf(labels);
    for (const side of sides(points.length)) {
      expect(product.cutRank(side)).toBe(rankAcross(axes, entries(axes), side));
    }
  });

  it("have the length of the cut-rank functional in the plane", () => {
    const estimate = spectrum.cssState([[1, 1, 1, 1]], SQUARE).estimate({ planarDirections: 1000 });
    expect(estimate.value).toBeCloseTo(new LabelProduct([label(2, 0, 1, 2, 3)], SQUARE).weightedLength(), 4);
  });

  it("reject wrong arguments", () => {
    const make = (labels: spectrum.SharedLabel[], points: number[][]) => () => new LabelProduct(labels, points);
    expectCode(make([label(0, 0)], [[0]]), "ShapeMismatch");
    expectCode(make([label(2)], [[0]]), "ShapeMismatch");
    expectCode(make([label(2, 1)], [[0]]), "InvalidArgument");
    expectCode(make([label(-1, 0)], [[0]]), "InvalidArgument");
    expectCode(make([label(2, 0.5)], [[0]]), "InvalidArgument");
    expectCode(make([label(2, 0)], [[0], [0, 1]]), "InvalidArgument");
    expectCode(make([label(2, 0)], [[Number.NaN]]), "NonFiniteCoordinate");
    expectCode(make([{ ...label(2, 0), size: 1 } as never], [[0]]), "InvalidArgument");
    const wire = new LabelProduct([label(2, 0, 1)], [[0], [1]]);
    expectCode(() => wire.cutRank([true]), "InvalidArgument");
    expectCode(() => wire.cutRank([1, 0] as never), "InvalidArgument");
    const space = new LabelProduct([label(2, 0, 1, 2)], [[0, 0, 0], [1, 0, 0], [0, 1, 0]]);
    expect(space.cutRank([true, false, false])).toBe(2);
    expectCode(() => space.weightedLength(), "DimensionMismatch");
    const many = new LabelProduct(Array.from({ length: 4 }, () => label(2 ** 31, 0, 1)), [[0], [1]]);
    expectCode(() => many.cutRank([true, false]), "EvaluationLimit");
    const large = new LabelProduct([label(2 ** 31, 0, 1), label(2, 0, 1)], [[0], [1]]);
    expectCode(() => large.cutRank([true, false]), "EvaluationLimit");
  });
});

/** The factor of the theorem for the given sizes. */
function ratio(b: number, q: number | undefined, squared: number): number {
  if (squared >= 1) return 0;
  const kept = 1 - squared;
  if (q === undefined) return kept;
  if (q + b === 0) return 0;
  return Math.max(0, (kept * (q - Math.log2(1 + Math.sqrt(squared / kept)))) / (q + b));
}

describe("the two-error bound", () => {
  it("is attained by leaving out a value of the label", () => {
    const wire = new LabelProduct([label(4, 0, 1)], [[0], [1]]);
    const diagonal = (n: number) => Array.from({ length: 16 }, (_, i) => (i % 5 === 0 && i < 5 * n ? 1n : 0n));
    const zero = diagonal(0);
    expect(wire.twoErrorBound(diagonal(3), zero)).toEqual({
      denominatorBits: 0,
      errorRatioSquared: 1 / 4,
      retainedRankRatio: 3 / 4,
      functionalLowerBound: 2 + Math.log2(3 / 4),
    });
    expect(rankAcross(axesOf(wire.labels), diagonal(3), [true, false])).toBe((4 * 3) / 4);
    // Nothing is left of Y, so there is no bound.
    expect(wire.twoErrorBound(zero, zero)).toEqual({ denominatorBits: 0, errorRatioSquared: 1, retainedRankRatio: 0 });
  });

  it("allows both errors to hide a wire in rank one", () => {
    const wire = new LabelProduct([label(2, 0, 1)], [[0, 0], [3, 4]]);
    for (const l of [1, 4, 16, 64]) {
      const large = 2n ** BigInt(l);
      // Z = [[1, 2^l], [2^-l, 1]], G = [[0, -2^l], [0, 0]], and E = [[0, 0], [-2^-l, 0]]
      const bound = wire.twoErrorBound([1n, large, dyadic(1n, l), 1n], [0n, -large, 0n, 0n]);
      const squared = 2 ** (-2 * l) / 2;
      expect(bound).toMatchObject({ denominatorBits: l, divisibilityBits: l });
      expect(bound.errorRatioSquared).toBeCloseTo(squared, 15);
      expect(bound.retainedRankRatio).toBeCloseTo(ratio(l, l, squared), 12);
      expect(2 * bound.retainedRankRatio).toBeLessThanOrEqual(1);
      if (bound.retainedRankRatio > 0) {
        expect(bound.functionalLowerBound).toBeCloseTo(5 + 5 * Math.log2(bound.retainedRankRatio), 9);
      }
    }
  });

  it("holds across every cut of random splittings", () => {
    const next = random(5);
    let useful = 0;
    for (let round = 0; round < 60; round++) {
      const [labels, points] = EXAMPLES[next(7)] as (typeof EXAMPLES)[number];
      const axes = axesOf(labels);
      const y = entries(axes);
      const [b, q] = [next(3), 1 + next(12)];
      const some = (bound: number, of: number) => (next(of) === 0 ? BigInt(next(2 * bound + 1) - bound) : 0n);
      // In units of 2^-b: E has small integers, and G multiples of 2^q.
      const e = y.map(() => some(1, 12));
      const g = y.map(() => some(3, 4) * 2n ** BigInt(q));
      const z = y.map((value, i) => ((value - (g[i] as bigint)) << BigInt(b)) - (e[i] as bigint));
      const bound = new LabelProduct(labels, points).twoErrorBound(z.map((value) => dyadic(value, b)), g);

      const bits = (value: bigint) => value.toString(2).replace(/^.*1/, "").length;
      const denominator = Math.max(0, ...z.map((value) => (value === 0n ? 0 : b - bits(value))));
      const powers = g.filter((value) => value !== 0n).map(bits);
      const divisible = powers.length ? Math.min(...powers) : undefined;
      const sum = (values: bigint[]) => Number(values.reduce((total, value) => total + value * value, 0n));
      const squared = sum(e) / 4 ** b / sum(y);
      expect(bound.denominatorBits).toBe(denominator);
      expect(bound.divisibilityBits).toBe(divisible);
      expect(bound.errorRatioSquared).toBeCloseTo(squared, 12);
      expect(bound.retainedRankRatio).toBeCloseTo(ratio(denominator, divisible, squared), 12);
      if (bound.retainedRankRatio > 0.5) useful += 1;
      for (const side of sides(points.length)) {
        const rank = rankAcross(axes, z, side);
        expect(rank).toBeGreaterThanOrEqual(bound.retainedRankRatio * rankAcross(axes, y, side) - 1e-9);
      }
    }
    expect(useful).toBeGreaterThan(10);
  });

  it("takes the entries of a diagram", () => {
    // A spider with three outputs has the entries 1 for 000 and 111.
    const graph = new Graph();
    const spider = graph.addVertex({ type: "Z", phase: phase(0) });
    const outputs = [0, 1, 2].map(() => graph.addVertex({ type: "boundary" }));
    for (const output of outputs) graph.addEdge(spider, output);
    graph.setBoundaries({ inputs: [], outputs });
    const product = new LabelProduct([label(2, 0, 1, 2)], TRIANGLE);
    const zero = Array.from({ length: 8 }, () => 0n);
    const bound = product.twoErrorBound(graph.evaluate().data, zero);
    expect(bound).toMatchObject({ denominatorBits: 0, errorRatioSquared: 0, retainedRankRatio: 1 });
    expect(bound.functionalLowerBound).toBeCloseTo(1.5, 12);
  });

  it("has no functional above dimension 2", () => {
    const wire = new LabelProduct([label(2, 0, 1)], [[0, 0, 0], [1, 0, 0]]);
    const bound = wire.twoErrorBound([1n, 0n, 0n, 1n], [0n, 0n, 0n, 0n]);
    expect(bound).toEqual({ denominatorBits: 0, errorRatioSquared: 0, retainedRankRatio: 1 });
  });

  it("rejects wrong entries", () => {
    const wire = new LabelProduct([label(2, 0, 1)], [[0], [1]]);
    const zero = [0n, 0n, 0n, 0n];
    const first = (entry: unknown) => () => wire.twoErrorBound([entry as bigint, 0n, 0n, 1n], zero);
    expectCode(() => wire.twoErrorBound([1n], zero), "ShapeMismatch");
    expectCode(() => wire.twoErrorBound(zero, []), "ShapeMismatch");
    expectCode(first({ coefficients: [0n, 1n, 0n, 0n], exponent: 0 }), "UnsupportedCoefficient");
    expectCode(first({ coefficients: [1n, 0n], exponent: 0 }), "InvalidArgument");
    expectCode(first({ coefficients: [1, 0, 0, 0], exponent: 0 }), "InvalidArgument");
    expectCode(first(dyadic(1n, -1)), "InvalidArgument");
    expectCode(first(2n ** 127n), "ArithmeticOverflow");
    expectCode(first(2n ** 100n), "ArithmeticOverflow");
    expectCode(() => wire.twoErrorBound(zero, zero, { maxEntries: 3 }), "EvaluationLimit");
  });
});
