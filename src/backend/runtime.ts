// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { GeoZxError } from "../errors.js";
import instantiate, {
  basicGates,
  checkEquivalence,
  circuitAmplitude,
  circuitGraph,
  optimizeLocal,
  optimizePhaseBlocks,
  reduceTCount,
  routeCircuit,
  synthesizeRotations,
  teleportPhases,
  type WasmCircuitGraph,
  WasmGraph,
  WasmLabels,
  WasmPlacedState,
} from "./wasm/geozx_wasm.js";

/** Supported boundary version, equal to `abi_version` in `crates/geozx-wasm`. */
const ABI_VERSION = 11;

/** Location or content of the `.wasm` file. The bundled file is the default. */
export type WasmSource = string | URL | Request | Response | BufferSource | WebAssembly.Module;

let ready = false;
let pending: Promise<void> | undefined;

async function compile(source: WasmSource): Promise<WebAssembly.Module> {
  if (source instanceof WebAssembly.Module) return source;
  const isLocation =
    typeof source === "string" || source instanceof URL || source instanceof Request;
  const content = isLocation ? await fetch(source) : source;
  if (!(content instanceof Response)) return WebAssembly.compile(content);
  if (!content.ok) {
    throw new Error(`failed to fetch ${content.url}: ${content.status} ${content.statusText}`);
  }
  // Streaming needs the MIME type, which not every server sends.
  return content.headers.get("Content-Type") === "application/wasm"
    ? WebAssembly.compileStreaming(content)
    : WebAssembly.compile(await content.arrayBuffer());
}

/**
 * The version that a module reports, or undefined if it is not a module of zxcjs. It is read from
 * a separate instance, because the generated code keeps the first instance that it is given.
 */
async function abiOf(module: WebAssembly.Module): Promise<unknown> {
  const known = WebAssembly.Module.exports(module);
  if (!known.some(({ name, kind }) => name === "abiVersion" && kind === "function")) return undefined;
  const imports: Record<string, Record<string, () => void>> = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    (imports[from] ??= {})[name] = () => {};
  }
  const { exports } = await WebAssembly.instantiate(module, imports);
  return (exports.abiVersion as () => unknown)();
}

async function load(source: WasmSource | undefined): Promise<void> {
  const module = await compile(
    source ?? new URL("./wasm/geozx_wasm_bg.wasm", import.meta.url),
  );
  const actual = await abiOf(module);
  if (actual !== ABI_VERSION) {
    const found = actual === undefined ? "a file that is not of zxcjs" : `${actual}`;
    throw new GeoZxError("IncompatibleWasm", `expected ABI ${ABI_VERSION}, got ${found}`);
  }
  await instantiate({ module_or_path: module });
  ready = true;
}

/** Initializes once. After a failure, the next call tries again. */
export function initialize(getSource: () => Promise<WasmSource | undefined>): Promise<void> {
  pending ??= getSource()
    .then(load)
    .catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
  return pending;
}

function requireReady(): void {
  if (!ready) {
    throw new GeoZxError("NotInitialized", "call `await init()` before using zxcjs");
  }
}

export function createWasmGraph(dimension: number): WasmGraph {
  requireReady();
  return new WasmGraph(dimension);
}

export function createCircuitGraph(
  ...args: Parameters<typeof circuitGraph>
): WasmCircuitGraph {
  requireReady();
  return circuitGraph(...args);
}

export function optimizePhases(...args: Parameters<typeof optimizePhaseBlocks>): string {
  requireReady();
  return optimizePhaseBlocks(...args);
}

export function routeGates(...args: Parameters<typeof routeCircuit>): string {
  requireReady();
  return routeCircuit(...args);
}

/** Operations on circuits in text form. */
export const circuits = {
  basic: (...args: Parameters<typeof basicGates>) => (requireReady(), basicGates(...args)),
  local: (...args: Parameters<typeof optimizeLocal>) => (requireReady(), optimizeLocal(...args)),
  teleport: (...args: Parameters<typeof teleportPhases>) => (requireReady(), teleportPhases(...args)),
  reduceT: (...args: Parameters<typeof reduceTCount>) => (requireReady(), reduceTCount(...args)),
  rotations: (...args: Parameters<typeof synthesizeRotations>) =>
    (requireReady(), synthesizeRotations(...args)),
  equivalence: (...args: Parameters<typeof checkEquivalence>) =>
    (requireReady(), checkEquivalence(...args)),
  amplitude: (...args: Parameters<typeof circuitAmplitude>) =>
    (requireReady(), circuitAmplitude(...args)),
};

export function createPlacedState(
  ...args: ConstructorParameters<typeof WasmPlacedState>
): WasmPlacedState {
  requireReady();
  return new WasmPlacedState(...args);
}

export function createLabels(...args: ConstructorParameters<typeof WasmLabels>): WasmLabels {
  requireReady();
  return new WasmLabels(...args);
}

export type { WasmGraph, WasmLabels, WasmPlacedState };
export type { WasmLocated, WasmMatch, WasmPattern } from "./wasm/geozx_wasm.js";
