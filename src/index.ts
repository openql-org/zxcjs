// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { initialize, type WasmSource } from "./backend/runtime.js";

export * from "./api.js";

/** Loads the WASM module. Call it once before any other API; later calls do nothing. */
export function init(source?: WasmSource): Promise<void> {
  return initialize(async () => source);
}
