// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Writes the results of calling geozx directly, which the tests use as expected values.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import "./core.mjs";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const output = execFileSync(
  "cargo",
  ["run", "--quiet", "--locked", "-p", "geozx-wasm", "--example", "reference"],
  { stdio: ["ignore", "pipe", "inherit"], maxBuffer: 2 ** 28 },
);
mkdirSync("tests/generated", { recursive: true });
writeFileSync("tests/generated/reference.json", output);
