// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../scripts/check-wasm.mjs", import.meta.url));
let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "zxcjs-wasm-"));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

function integer(value: number): number[] {
  return value < 128 ? [value] : [(value & 127) | 128, ...integer(value >> 7)];
}
const sized = (bytes: number[]) => [...integer(bytes.length), ...bytes];
const text = (value: string) => sized([...Buffer.from(value)]);

/** Checks a module that consists of the given function names only. */
function check(names?: string[]) {
  const bytes = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  if (names) {
    const list = [...integer(names.length), ...names.flatMap((name, i) => [...integer(i), ...text(name)])];
    // The names of the module (0) and of the functions (1).
    bytes.push(0, ...sized([...text("name"), 0, ...sized(text("m")), 1, ...sized(list)]));
  }
  const file = join(work, "test.wasm");
  writeFileSync(file, Uint8Array.from(bytes));
  return spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf8" });
}
const USED = [
  "<geozx[0a1b]::zx::graph::Graph>::fuse", "geozx::circuits::routing::topology::build",
  "<geozx[0a1b]::algebra::phase::RationalPhase as core[2c]::fmt::Debug>::fmt",
  "<geozx[0a1b]::tensor_network::Tensor<geozx[0a1b]::algebra::scalar::Cyclotomic8>>::new",
];

it("accepts the parts that zxcjs uses", () => {
  const result = check([...USED, "<alloc[1f]::raw_vec::RawVec<geozx[0a1b]::topology::Braid>>::grow_one"]);
  expect([result.status, result.stderr]).toEqual([0, ""]);
  expect(result.stdout).toContain("4 functions");
});

it.each([
  "geozx[0a1b]::topology::khovanov::khovanov_homology",
  "<geozx[0a1b]::tensor_network::Tensor<i64>>::contract",
  "<geozx[0a1b]::tensor_network::Network<i64>>::new",
  "<&geozx[0a1b]::category::Arrow as core[2c]::fmt::Debug>::fmt",
  "<geozx[0a1b]::algebra::free_group::FreeWord>::reduce",
  "geozx::added_later::f",
])("rejects %s", (name) => {
  const result = check([...USED, name]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(name);
});

it("fails when there is nothing to check", () => {
  expect(check().stderr).toContain("no function names");
  expect(check(["main"]).stderr).toContain("no functions of geozx");
});
