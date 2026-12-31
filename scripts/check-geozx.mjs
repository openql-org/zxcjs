// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Pins the core's build inputs even when a local checkout has uncommitted changes.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./core.mjs";

const lock = new URL("../.github/geozx-source.json", import.meta.url);
const walk = (directory) => readdirSync(join(root, directory), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? walk(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
const paths = ["Cargo.toml", "README.md", "LICENSE", ...walk("src")];
if (existsSync(join(root, "build.rs"))) paths.push("build.rs");
const files = Object.fromEntries(paths.sort().map((path) => [
  path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex"),
]));

if (process.argv[2] === "--record") {
  writeFileSync(lock, `${JSON.stringify({ repository: "openql-org/geozx", files }, null, 2)}\n`);
  console.log("recorded geozx build inputs; review the source and lock changes together");
} else if (process.argv.length === 2) {
  const expected = JSON.parse(readFileSync(lock, "utf8"));
  if (JSON.stringify(files) !== JSON.stringify(expected.files)) {
    throw new Error("geozx build inputs differ from .github/geozx-source.json; review the core changes before recording a new lock");
  }
  console.log("geozx source matches the pinned build inputs");
} else {
  throw new Error("usage: node scripts/check-geozx.mjs [--record]");
}
