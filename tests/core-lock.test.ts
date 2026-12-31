// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const FILES = ["Cargo.toml", "README.md", "LICENSE", "src/lib.rs"];
let work: string;

function writeCore(directory: string): void {
  mkdirSync(join(work, directory, "src"), { recursive: true });
  for (const file of FILES) writeFileSync(join(work, directory, file), "fixture\n");
}
const run = (...args: string[]) =>
  spawnSync(process.execPath, [join(work, "zxcjs/scripts/check-geozx.mjs"), ...args], { encoding: "utf8" });

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "zxcjs-core-lock-"));
  mkdirSync(join(work, "zxcjs/.github"), { recursive: true });
  // With the manifest of this repository, the check has to find the core that Cargo compiles.
  for (const file of ["scripts/check-geozx.mjs", "scripts/core.mjs", "crates/geozx-wasm/Cargo.toml"]) {
    mkdirSync(join(work, "zxcjs", file, ".."), { recursive: true });
    copyFileSync(new URL(`../${file}`, import.meta.url), join(work, "zxcjs", file));
  }
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

it("rejects changed and additional core build inputs", () => {
  writeCore("zxcjs/geozx");
  expect(run("--record").status).toBe(0);
  expect(run().status).toBe(0);
  writeFileSync(join(work, "zxcjs/geozx/src/lib.rs"), "changed\n");
  const changed = run();
  expect(changed.status).toBe(1);
  expect(changed.stderr).toContain("geozx build inputs differ");
  writeFileSync(join(work, "zxcjs/geozx/src/lib.rs"), "fixture\n");
  writeFileSync(join(work, "zxcjs/geozx/build.rs"), "unexpected build script\n");
  expect(run().status).toBe(1);
});

it("checks the core that Cargo compiles, not another checkout next to the repository", () => {
  writeCore("zxcjs/geozx");
  writeCore("geozx");
  expect(run("--record").status).toBe(0);
  writeFileSync(join(work, "geozx/src/lib.rs"), "changed\n");
  expect(run().status).toBe(0);
  writeFileSync(join(work, "geozx/src/lib.rs"), "fixture\n");
  writeFileSync(join(work, "zxcjs/geozx/src/lib.rs"), "changed\n");
  expect(run().status).toBe(1);
});

it("follows the path in the manifest", () => {
  writeCore("zxcjs/geozx");
  expect(run("--record").status).toBe(0);
  const manifest = join(work, "zxcjs/crates/geozx-wasm/Cargo.toml");
  renameSync(join(work, "zxcjs/geozx"), join(work, "core"));
  expect(run().status).toBe(1);
  writeFileSync(manifest, '[dependencies]\ngeozx = { path = "../../../core" }\n');
  expect(run().status).toBe(0);
  writeFileSync(manifest, '[dependencies]\ngeozx = "1"\n');
  const missing = run();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("no path to geozx");
});

it("tells how to fetch a submodule that is missing", () => {
  const expectHelp = () => {
    const { status, stderr } = run();
    expect(status).toBe(1);
    expect(stderr).toContain("git submodule update --init");
    expect(stderr).not.toContain("ENOENT");
  };
  expectHelp();
  mkdirSync(join(work, "zxcjs/geozx")); // as Git leaves it after a clone
  expectHelp();
});

it("accepts a link to the core", () => {
  writeCore("geozx");
  symlinkSync("../geozx", join(work, "zxcjs/geozx"));
  expect(run("--record").status).toBe(0);
  expect(run().status).toBe(0);
  writeFileSync(join(work, "geozx/src/lib.rs"), "changed\n");
  expect(run().status).toBe(1);
});
