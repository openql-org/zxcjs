// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { readFile } from "node:fs/promises";
import { initialize, type WasmSource } from "./backend/runtime.js";

export * from "./api.js";

/** Node.js counterpart of `index.ts`. It reads `file:` URLs itself, since `fetch` rejects them. */
export function init(source?: WasmSource): Promise<void> {
  return initialize(async () => {
    const location = source ?? new URL("./backend/wasm/geozx_wasm_bg.wasm", import.meta.url);
    if (typeof location !== "string" && !(location instanceof URL)) return location;
    return String(location).startsWith("file:") ? readFile(new URL(location)) : location;
  });
}
