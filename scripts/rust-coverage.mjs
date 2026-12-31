// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Runs the Rust tests of the WASM boundary and fails unless they reach every line and function of
// crates/geozx-wasm. geozx has its own check. Needs `rustup component add llvm-tools`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import "./core.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const sources = join(root, "crates/geozx-wasm/src");
const target = join(root, "target/coverage");
const profiles = join(target, "profiles");
const run = (command, args, env = {}) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 2 ** 28,
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ...env },
  });

const host = /^host: (.*)$/m.exec(run("rustc", ["-vV"]))[1];
const tools = join(run("rustc", ["--print", "sysroot"]).trim(), "lib/rustlib", host, "bin");
if (!existsSync(join(tools, "llvm-cov"))) {
  console.error("error: the LLVM tools are missing; run `rustup component add llvm-tools`");
  process.exit(1);
}

rmSync(profiles, { recursive: true, force: true });
mkdirSync(profiles, { recursive: true });
const env = {
  CARGO_TARGET_DIR: target,
  CARGO_ENCODED_RUSTFLAGS: "-Cinstrument-coverage",
  LLVM_PROFILE_FILE: join(profiles, "%p-%m.profraw"),
};
const args = ["test", "--quiet", "--locked", "-p", "geozx-wasm", "--lib"];
const [binary] = run("cargo", [...args, "--no-run", "--message-format=json"], env)
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .flatMap((line) => JSON.parse(line).executable ?? []);
run("cargo", args, env);

const merged = join(profiles, "merged.profdata");
const raw = readdirSync(profiles).filter((name) => name.endsWith(".profraw"));
const inputs = raw.map((name) => join(profiles, name));
run(join(tools, "llvm-profdata"), ["merge", "-sparse", ...inputs, "-o", merged]);
const report = run(join(tools, "llvm-cov"), [
  "export",
  "--format=lcov",
  `--instr-profile=${merged}`,
  binary,
  sources,
]);

let failed = false;
let count = 0;
for (const section of report.split("end_of_record")) {
  const records = section.split("\n").map((line) => /^(\w+):(.*)$/.exec(line)?.slice(1) ?? []);
  const values = (key) => records.filter(([name]) => name === key).map(([, value]) => value);
  const [file] = values("SF");
  if (file === undefined) continue;
  count += 1;
  // A generic function or closure has one entry per instance; one that ran is enough.
  const starts = new Map(values("FN").map((value) => [value.replace(/^\d+,/, ""), parseInt(value, 10)]));
  const functions = new Map([...starts.values()].map((line) => [line, 0]));
  for (const value of values("FNDA")) {
    const line = starts.get(value.replace(/^\d+,/, ""));
    functions.set(line, functions.get(line) + parseInt(value, 10));
  }
  const lines = new Map(values("DA").map((value) => value.split(",").map(Number)));
  const summary = [["lines", lines], ["functions", functions]].map(([name, hits]) => {
    const missed = [...hits].filter(([, n]) => n === 0).map(([line]) => line);
    failed ||= missed.length > 0;
    const at = missed.length > 0 ? ` (not reached: ${missed.join(", ")})` : "";
    return `${name} ${hits.size - missed.length}/${hits.size}${at}`;
  });
  console.log(`${relative(root, file)}: ${summary.join(", ")}`);
}
if (count === 0) throw new Error("the report holds no source files");
if (failed) {
  console.error("error: the Rust tests do not reach every line and function of the boundary");
  process.exit(1);
}
