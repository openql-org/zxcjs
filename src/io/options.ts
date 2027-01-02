// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { GeoZxError, type GeoZxErrorCode } from "../errors.js";
import { checkOptions } from "../options.js";

export interface ParseOptions {
  /**
   * Rounds angles that are not rational multiples of π, such as `rz(0.3)`, to multiples of
   * π / 2^48. By default they are an error.
   */
  readonly approximateAngles?: boolean;
  /**
   * Leaves out measurements after which nothing happens to the qubit. By default every
   * measurement is an error.
   */
  readonly ignoreFinalMeasurements?: boolean;
  /**
   * Largest number of gates after expanding definitions, without barriers. The default is
   * 1,000,000. The work of the expansion is limited in proportion, so that definitions without
   * gates are limited too.
   */
  readonly maxGates?: number;
  /**
   * For `.qc`: starts the variables that are not listed in `.i` in the state 0, as circuits with
   * ancillas often assume. By default all variables are inputs.
   */
  readonly zeroAncillas?: boolean;
  /** For Quipper: the subroutine to read in place of the main circuit. */
  readonly subroutine?: string;
}

const DEFAULT_MAX_GATES = 1_000_000;
/** Largest depth of parentheses in an angle and of definitions that use each other. */
export const MAX_NESTING = 200;

export function failure(line: number, detail: string, code: GeoZxErrorCode = "ParseError", limit?: string) {
  return new GeoZxError(code, `line ${line}: ${detail}`, { limit });
}

/** Runs an action and adds the line number to its errors. */
export function atLine<T>(line: number, action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (!(error instanceof GeoZxError) || error.message.includes("line ")) throw error;
    const code = error.code === "InvalidArgument" ? "ParseError" : error.code;
    throw failure(line, error.message.replace(`${error.code}: `, ""), code, error.limit);
  }
}

/** The validated `maxGates`, after checking the names of all options. */
export function gateLimit(options: ParseOptions): number {
  checkOptions(options, [
    "approximateAngles", "ignoreFinalMeasurements", "maxGates", "zeroAncillas", "subroutine",
  ]);
  const { maxGates = DEFAULT_MAX_GATES } = options;
  if (maxGates !== Number.POSITIVE_INFINITY && !(Number.isSafeInteger(maxGates) && maxGates >= 0)) {
    throw new GeoZxError("InvalidArgument", "maxGates must be a non-negative integer or Infinity");
  }
  return maxGates;
}

/** Limit on the work of an expansion, which allows short circuits with long definitions. */
export const workLimit = (gates: number, perGate: number) => Math.max(gates, 1000) * perGate;

export function tooManyGates(line: number, limit: number): GeoZxError {
  return failure(line, `more than ${limit} gates; raise maxGates to allow it`, "CircuitLimit", "maxGates");
}
