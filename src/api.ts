// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// The declarations use `Symbol.dispose`, which the libraries of older targets lack.
/// <reference lib="esnext.disposable" preserve="true" />

export * as analysis from "./analysis.js";
export type { WasmSource } from "./backend/runtime.js";
export { Circuit } from "./circuit/circuit.js";
export type {
  CircuitGraph,
  CircuitGraphOptions,
  CircuitOptions,
  Gate,
  GateName,
} from "./circuit/circuit.js";
export { GeoZxError } from "./errors.js";
export type { BoundaryErrorCode, CoreErrorCode, GeoZxErrorCode, GeoZxErrorOptions } from "./errors.js";
export { MeasurementPattern } from "./flow.js";
export * as flow from "./flow.js";
export * as geometry from "./geometry.js";
export { Graph } from "./graph.js";
export type { Boundaries, EdgeOptions, GraphOptions, VertexOptions } from "./graph.js";
export * as io from "./io/index.js";
export * as optimize from "./circuit/optimize.js";
export * as quantitative from "./quantitative.js";
export * as rewrite from "./rewrite.js";
export * as simplify from "./simplify.js";
export * as spectrum from "./spectrum.js";
export * from "./types.js";
