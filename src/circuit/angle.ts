// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { GeoZxError } from "../errors.js";
import type { Phase } from "../types.js";

/** Phases closer than this to an approximated angle are not distinguished: π / 2^48. */
const APPROXIMATION = 2 ** 48;

export function rational(numerator: bigint, denominator = 1n): Phase {
  if (denominator === 0n) throw new GeoZxError("ZeroDenominator", "division by zero");
  let [a, b] = [numerator < 0n ? -numerator : numerator, denominator < 0n ? -denominator : denominator];
  while (b !== 0n) [a, b] = [b, a % b];
  const divisor = denominator < 0n ? -a : a;
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

export const add = (a: Phase, b: Phase): Phase =>
  rational(
    a.numerator * b.denominator + b.numerator * a.denominator,
    a.denominator * b.denominator,
  );
export const multiply = (a: Phase, b: Phase): Phase =>
  rational(a.numerator * b.numerator, a.denominator * b.denominator);

const ZERO = rational(0n);
const toNumber = (a: Phase) => Number(a.numerator) / Number(a.denominator);

/** An angle in radians: exactly `plain + pi · π`, or a floating-point value. */
export type Angle = { readonly plain: Phase; readonly pi: Phase } | number;

/**
 * Numerators and denominators of exact angles have at most this many bits. Beyond that an angle
 * becomes a floating-point value, so that a short expression cannot take unlimited time.
 */
const MAX_BITS = 256;
const BOUND = 1n << BigInt(MAX_BITS);

const fits = ({ numerator, denominator }: Phase) =>
  numerator < BOUND && numerator > -BOUND && denominator < BOUND;

/** The exact angle if it is small enough, and the floating-point value otherwise. */
const limited = (plain: Phase, pi: Phase, value: () => number): Angle =>
  fits(plain) && fits(pi) ? { plain, pi } : value();

export const PI: Angle = { plain: ZERO, pi: rational(1n) };

/** Reads a decimal number such as `1.5e-3` exactly. */
export function decimalAngle(text: string): Angle {
  const [, sign, whole, fraction = "", exponent = "0"] =
    /^([+-]?)(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/.exec(text) ?? [];
  if (whole === undefined || whole + fraction === "" || Math.abs(Number(exponent)) > 1000) {
    throw new GeoZxError("ParseError", `not a number: ${text}`);
  }
  if (whole.length + fraction.length > MAX_BITS) return Number(text);
  const digits = BigInt(whole + fraction) * (sign === "-" ? -1n : 1n);
  const scale = Number(exponent) - fraction.length;
  const plain =
    scale < 0 ? rational(digits, 10n ** BigInt(-scale)) : rational(digits * 10n ** BigInt(scale));
  return limited(plain, ZERO, () => Number(text));
}

const isZero = (a: Phase) => a.numerator === 0n;
export const radians = (a: Angle): number =>
  typeof a === "number" ? a : toNumber(a.plain) + toNumber(a.pi) * Math.PI;

export function addAngles(a: Angle, b: Angle): Angle {
  if (typeof a === "number" || typeof b === "number") return radians(a) + radians(b);
  return limited(add(a.plain, b.plain), add(a.pi, b.pi), () => radians(a) + radians(b));
}

export function multiplyAngles(a: Angle, b: Angle): Angle {
  if (typeof a === "number" || typeof b === "number") return radians(a) * radians(b);
  if (!isZero(a.pi) && !isZero(b.pi)) return radians(a) * radians(b); // contains π²
  return limited(
    multiply(a.plain, b.plain),
    add(multiply(a.pi, b.plain), multiply(a.plain, b.pi)),
    () => radians(a) * radians(b),
  );
}

export const negateAngle = (a: Angle): Angle =>
  multiplyAngles({ plain: rational(-1n), pi: ZERO }, a);

const inverse = (a: Phase) => rational(a.denominator, a.numerator);

export function divideAngles(a: Angle, b: Angle): Angle {
  if (typeof b !== "number") {
    if (isZero(b.pi)) return multiplyAngles(a, { plain: inverse(b.plain), pi: ZERO });
    if (typeof a !== "number" && isZero(b.plain) && isZero(a.plain)) {
      return limited(multiply(a.pi, inverse(b.pi)), ZERO, () => radians(a) / radians(b));
    }
  }
  return radians(a) / radians(b);
}

const bitLength = (n: bigint) => (n < 0n ? -n : n).toString(2).length;

export function powerAngle(a: Angle, b: Angle): Angle {
  if (typeof a !== "number" && typeof b !== "number" && isZero(a.pi) && isZero(b.pi)) {
    const { numerator, denominator } = b.plain;
    const negative = numerator < 0n && !isZero(a.plain);
    const n = negative ? -numerator : numerator;
    // A number of k bits is at least 2^(k-1), so larger powers do not fit.
    const bits = Math.max(bitLength(a.plain.numerator), bitLength(a.plain.denominator));
    if (denominator === 1n && n >= 0n && n <= 1000n && (bits - 1) * Number(n) <= MAX_BITS) {
      const [p, q] = [a.plain.numerator ** n, a.plain.denominator ** n];
      const power = negative ? rational(q, p) : rational(p, q);
      return limited(power, ZERO, () => radians(a) ** radians(b));
    }
  }
  return radians(a) ** radians(b);
}

/**
 * The angle as a multiple of π. An angle that is not a known rational multiple is rounded when
 * `approximate` is set and rejected otherwise.
 */
export function toPhase(angle: Angle, approximate: boolean): Phase {
  if (typeof angle !== "number" && isZero(angle.plain)) return angle.pi;
  const value = radians(angle);
  if (!approximate) {
    throw new GeoZxError(
      "InexactAngle",
      `${value} radians is not a rational multiple of π; set approximateAngles to round it`,
    );
  }
  const scaled = Math.round((value / Math.PI) * APPROXIMATION);
  if (!Number.isSafeInteger(scaled)) {
    // Beyond this size the rounding error is larger than the documented one.
    throw new GeoZxError("InexactAngle", `${value} radians is too large to round`);
  }
  return rational(BigInt(scaled), BigInt(APPROXIMATION));
}
