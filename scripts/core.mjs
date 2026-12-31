// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Finds the sources of geozx, and ends the process with instructions if they are missing.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The path is taken from the manifest, so that it is that of the sources that Cargo compiles.
const manifest = new URL("../crates/geozx-wasm/Cargo.toml", import.meta.url);
const [, path] = /^geozx\s*=\s*\{[^}\n]*\bpath\s*=\s*"([^"]+)"/m.exec(readFileSync(manifest, "utf8")) ?? [];
if (path === undefined) throw new Error("no path to geozx in crates/geozx-wasm/Cargo.toml");

/** Directory of the geozx sources. */
export const root = fileURLToPath(new URL(`${path}/`, manifest));

// Git leaves an empty directory for a submodule that has not been fetched.
if (!existsSync(join(root, "Cargo.toml"))) {
  console.error(`error: the Rust core is missing in ${root}
It is a Git submodule. Fetch it with this command, and try again:

  git submodule update --init
`);
  process.exit(1);
}
