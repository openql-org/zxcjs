// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Unpacks the package elsewhere and checks that it loads as it does for users.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const work = mkdtempSync(join(tmpdir(), "zxcjs-package-"));
try {
  const report = execFileSync("npm", ["pack", "--json", "--pack-destination", work], {
    encoding: "utf8",
  });
  const [{ filename, files, size }] = JSON.parse(report);
  const paths = files.map((file) => file.path);
  for (const path of [
    "LICENSE",
    "README.md",
    "dist/index.js",
    "dist/index.d.ts",
    "dist/node.js",
    "dist/backend/wasm/geozx_wasm.js",
    "dist/backend/wasm/geozx_wasm.d.ts",
    "dist/backend/wasm/geozx_wasm_bg.wasm",
  ]) {
    if (!paths.includes(path)) throw new Error(`missing from package: ${path}`);
  }

  const target = join(work, "node_modules/@zxcjs/zxcjs");
  mkdirSync(target, { recursive: true });
  execFileSync("tar", ["-xzf", join(work, filename), "-C", target, "--strip-components=1"]);
  writeFileSync(
    join(work, "main.mjs"),
    `import { Circuit, flow, geometry, init, Graph, optimize, quantitative, simplify, spectrum } from "@zxcjs/zxcjs";
await init();
const g = new Graph();
g.addVertex({ type: "Z" });
const [value] = g.evaluate().data;
if (value.coefficients[0] !== 2n || value.exponent !== 0) throw new Error("wrong scalar");
const v = g.addVertex({ type: "Z" });
g.addEdge(g.addVertex({ type: "Z" }), v);
if (simplify.spider(g).steps.length !== 1) throw new Error("wrong number of steps");
if (geometry.wireCost(g).value !== 0) throw new Error("wrong cost");
if (quantitative.compare(g, g).distance !== 0) throw new Error("wrong distance");
if (spectrum.graphState([[0, 1], [1, 0]], [[0], [3]]).estimate().value !== 3) throw new Error("wrong estimate");
g.dispose();
const routed = optimize.route(new Circuit(3).add("cx", [0, 2]), [[0, 1], [1, 2]]);
const { graph } = new Circuit(1).add("t", [0]).add("h", [0]).toGraph();
simplify.graphLike(graph);
if (!flow.findGflow(graph).found) throw new Error("no flow");
flow.extractPattern(graph).dispose();
if (routed.swaps !== 2) throw new Error("wrong number of swaps");
`,
  );
  execFileSync("node", [join(work, "main.mjs")], { stdio: "inherit" });

  // The declarations also have to pass for users who check those of their dependencies.
  writeFileSync(join(work, "main.mts"), `import { type EdgeId, Graph, init, rewrite, type WasmSource } from "@zxcjs/zxcjs";
export async function first(source?: WasmSource): Promise<EdgeId | undefined> {
  await init(source);
  const graph: Graph = new Graph();
  return rewrite.findMatches(graph, "ZX_HH")[0]?.edges[0];
}
`);
  const compiler = fileURLToPath(new URL("../node_modules/.bin/tsc", import.meta.url));
  for (const [module, resolution, target] of [
    ["NodeNext", "NodeNext", "ES2022"],
    ["ESNext", "bundler", "ES2022"],
    // Without the newer libraries, which the declarations have to name themselves
    ["ESNext", "bundler", "ES2020"],
  ]) {
    execFileSync(compiler, [
      "--noEmit", "--strict", "--target", target, "--lib", `${target},DOM`, "--module", module, "--moduleResolution", resolution,
      "--types", "", join(work, "main.mts"),
    ], { cwd: work, stdio: "inherit" });
  }
  console.log(`package ok: ${paths.length} files, ${size} bytes packed`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
