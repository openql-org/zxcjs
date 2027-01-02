// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// The declarations use `ErrorOptions`, which the libraries of older targets lack.
/// <reference lib="es2022.error" preserve="true" />

/** Errors returned by `geozx`, under the names used in Rust. */
export type CoreErrorCode =
  | "ZeroDenominator"
  | "UnsupportedPhase"
  | "UnsupportedCoefficient"
  | "EvaluationLimit"
  | "RankLimit"
  | "StabilizerLimit"
  | "UnsupportedStabilizerOperation"
  | "ImpossibleMeasurement"
  | "InvalidStabilizerState"
  | "SpectrumLimit"
  | "InvalidBinaryMatrix"
  | "InvalidGraphState"
  | "DependentGenerators"
  | "InvalidCut"
  | "InvalidIntegrationSettings"
  | "ShapeMismatch"
  | "SpaceMismatch"
  | "BoundaryTypeMismatch"
  | "InvalidTolerance"
  | "ArithmeticOverflow"
  | "DimensionMismatch"
  | "NonFiniteCoordinate"
  | "GeometryOverflow"
  | "InvalidEmbeddingDimension"
  | "ExpectedOrdinaryZx"
  | "ZeroDimensionalSite"
  | "UnknownSite"
  | "UnknownNode"
  | "UnknownEdge"
  | "InvalidPhase"
  | "InvalidQubit"
  | "GFlowLimit"
  | "PauliFlowLimit"
  | "InvalidPauliFlow"
  | "InvalidMeasurementLabels"
  | "InvalidGFlow"
  | "NoGFlow"
  | "NoPauliFlow"
  | "RoutingLimit"
  | "NoRoute"
  | "ProgramLimit"
  | "InvalidProgram"
  | "UnsupportedProgramOperation"
  | "InvalidPhaseGadget"
  | "NumericalOverflow"
  | "NumericalPrecisionLoss"
  | "ConstructionLimit"
  | "QasmLimit"
  | "UnsupportedQasm"
  | "QasmSyntax"
  | "NotGraphLike"
  | "GraphLikeLimit"
  | "InvalidGraphRewrite"
  | "ExtractionStalled"
  | "ExtractionLimit"
  | "StaleRewriteMatch"
  | "RewriteInvariantViolation"
  | "SemanticMismatch"
  | "NonLocalEdge"
  | "InvalidBoundary"
  | "InvalidArity";

/** Errors raised at the WASM boundary or in TypeScript. */
export type BoundaryErrorCode =
  | "NotInitialized"
  | "IncompatibleWasm"
  | "Disposed"
  | "InvalidArgument"
  /** Malformed text of a circuit or a diagram. */
  | "ParseError"
  /** Text that is well-formed but uses something zxcjs does not support. */
  | "Unsupported"
  /** An angle that is not a rational multiple of π. */
  | "InexactAngle"
  /** A circuit that is too large, or whose definitions are nested too deeply. */
  | "CircuitLimit"
  /** A panic in Rust, which indicates a bug in the library. */
  | "Internal";

export type GeoZxErrorCode = CoreErrorCode | BoundaryErrorCode;

export interface GeoZxErrorOptions extends ErrorOptions {
  readonly limit?: string | undefined;
}

/** The error thrown by zxcjs; `code` tells its kind. */
export class GeoZxError extends Error {
  override readonly name = "GeoZxError";
  readonly code: GeoZxErrorCode;
  /**
   * The option whose limit was exceeded, such as `maxWork`. For `EvaluationLimit` it is a field of
   * the option `limits`, if the function has that option. It is undefined for other errors, and for
   * a size that no option allows.
   */
  readonly limit: string | undefined;

  constructor(code: GeoZxErrorCode, detail: string, options?: GeoZxErrorOptions) {
    super(detail === code ? code : `${code}: ${detail}`, options);
    this.code = code;
    this.limit = options?.limit;
  }
}

/** The value of an operation of the boundary that returns JSON. */
export function call<T>(operation: () => string): T {
  try {
    return JSON.parse(operation()) as T;
  } catch (thrown) {
    throw fromWasm(thrown);
  }
}

/** Converts the string `"code|detail"` or `"code:limit|detail"` of the boundary to a typed error. */
export function fromWasm(thrown: unknown): GeoZxError {
  if (thrown instanceof GeoZxError) return thrown;
  if (typeof thrown === "string") {
    const separator = thrown.indexOf("|");
    if (separator > 0) {
      const [code, limit] = thrown.slice(0, separator).split(":") as [GeoZxErrorCode, string?];
      return new GeoZxError(code, thrown.slice(separator + 1), { limit });
    }
  }
  const detail = thrown instanceof Error ? thrown.message : String(thrown);
  return new GeoZxError("Internal", detail, { cause: thrown });
}
