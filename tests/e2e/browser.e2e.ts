// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { readdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import type * as Zxcjs from "../../src/index.js";
import { DEVELOPMENT } from "./playwright.config.js";

declare global {
  interface Window {
    zxcjs: typeof Zxcjs;
  }
}

/** Errors of the page that no code handled. */
const failures = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  failures.set(page, list);
  page.on("pageerror", (error) => list.push(String(error)));
});
test.afterEach(({ page }) => expect(failures.get(page)).toEqual([]));

test.describe("the package as native modules", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/pages/");
    await page.waitForFunction(() => window.zxcjs !== undefined);
  });

  test("evaluates and rewrites a diagram", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { GeoZxError, Graph, init, simplify } = window.zxcjs;
      const codeOf = (action: () => unknown) => {
        try {
          action();
        } catch (error) {
          return error instanceof GeoZxError ? error.code : String(error);
        }
        return "none";
      };
      const early = codeOf(() => new Graph());
      await init();
      const g = new Graph();
      const input = g.addVertex({ type: "boundary" });
      const z = g.addVertex({ type: "Z", phase: { numerator: 1n, denominator: 4n } });
      const output = g.addVertex({ type: "boundary" });
      g.addEdge(input, z);
      g.addEdge(z, output);
      g.setBoundaries({ inputs: [input], outputs: [output] });
      const matrix = g.evaluate().data.map((s) => [...s.coefficients, s.exponent].join());
      const rules = simplify.basic(g.compose(g)).steps.map(({ rule }) => rule);
      g.dispose();
      return { early, matrix, rules, late: codeOf(() => g.validate()) };
    });
    expect(result).toEqual({
      early: "NotInitialized",
      // diag(1, ω)
      matrix: ["1,0,0,0,0", "0,0,0,0,0", "0,0,0,0,0", "0,1,0,0,0"],
      rules: ["ZX_IDENTITY", "ZX_IDENTITY", "ZX_Z_FUSION"],
      late: "Disposed",
    });
  });

  test("loads the file from another place, also after a failure", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { Graph, init } = window.zxcjs;
      const failure = await init("/missing.wasm").then(() => "none", String);
      // The server sends this one without the type of WebAssembly.
      await init("/plain/backend/wasm/geozx_wasm_bg.wasm");
      return { failure, vertices: new Graph().snapshot().vertices.length };
    });
    expect(result.failure).toContain("404");
    expect(result.vertices).toBe(0);
  });

  test("rebuilds a circuit with thousands of gates", async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { analysis, Circuit, init, optimize, simplify } = window.zxcjs;
      await init();
      const circuit = new Circuit(20);
      for (let i = 0; i < 2000; i += 1) {
        circuit.add("cx", [i % 20, (i + 1 + (i % 19)) % 20]);
        circuit.add("s", [(i * 3) % 20]).add("h", [(i * 11) % 20]);
      }
      const { graph } = circuit.toGraph();
      const options = { verification: "notRequested" } as const;
      const reduced = simplify.reduce(graph, options);
      const { circuit: rebuilt } = optimize.extract(reduced.graph, options);
      const { type } = analysis.equivalence(circuit, rebuilt);
      return { given: circuit.gates.length, rebuilt: rebuilt.gates.length, type };
    });
    expect(result.given).toBe(6000);
    expect(result.rebuilt).toBeLessThan(6000);
    // They can differ by a factor, which `extract` returns separately.
    expect(["equal", "proportional"]).toContain(result.type);
  });

  const examples = readdirSync(new URL("../../examples", import.meta.url));
  for (const name of examples.filter((file) => /^\d.*\.js$/.test(file))) {
    test(`runs the example ${name}`, async ({ page }) => {
      const lines: string[] = [];
      page.on("console", (message) => lines.push(message.text()));
      // The examples check their results, and the import fails when they are wrong.
      await page.evaluate(async (file) => {
        await import(file);
      }, `/examples/${name}`);
      expect(lines.length).toBeGreaterThan(0);
    });
  }
});

test("works under a strict content security policy", async ({ page }) => {
  await page.goto("/pages/policy.html");
  await expect(page.locator("#result")).toHaveText("T count 7");
});

test.describe("the page of the examples", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/examples/browser/");
    await expect(page.getByRole("button", { name: "Simplify" })).toBeEnabled();
  });

  test("simplifies the given circuit and draws the diagram", async ({ page }) => {
    await expect(page.locator("#result")).toContainText(/before: .* T count 2\n/);
    await expect(page.locator("#result")).toContainText(/after: .* T count 0\n/);
    await expect(page.locator("#result")).toContainText("OPENQASM 2.0;");
    expect(await page.locator("#diagram circle").count()).toBeGreaterThanOrEqual(6);
  });

  test("takes another circuit, and shows where one is malformed", async ({ page }) => {
    const source = page.getByLabel("Circuit in OpenQASM", { exact: true });
    const header = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[1];\n';
    await source.fill(`${header}h q[3];`);
    await page.getByRole("button", { name: "Simplify" }).click();
    await expect(page.locator("#result")).toContainText("line 4");
    await source.fill(`${header}h q[0];\nh q[0];`);
    await page.getByRole("button", { name: "Simplify" }).click();
    await expect(page.locator("#result")).toContainText("before: 2 gates");
    await expect(page.locator("#result")).toContainText("after: 0 gates");
  });
});

for (const [name, address] of [["built by", "/app/dist/"], ["served by", `${DEVELOPMENT}/`]] as const) {
  test(`works in an application ${name} Vite, on the page and in a worker`, async ({ page }) => {
    await page.goto(address);
    const expected = '{"tCount":0,"relation":"equal","power":"0n"}';
    await expect(page.locator("#page")).toHaveText(expected);
    await expect(page.locator("#worker")).toHaveText(expected);
  });
}
