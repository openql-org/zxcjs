// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

const bundled = readFileSync(new URL("../src/backend/wasm/geozx_wasm_bg.wasm", import.meta.url));

/** A module with only `abiVersion` and the start function, as another version would have them. */
function moduleWithAbi(version: number): Uint8Array<ArrayBuffer> {
  const name = (text: string) => [text.length, ...new TextEncoder().encode(text)];
  const section = (id: number, content: number[]) => [id, content.length, ...content];
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 0, 0]), // types () -> i32 and () -> ()
    ...section(3, [2, 0, 1]),
    ...section(7, [2, ...name("abiVersion"), 0, 0, ...name("__wbindgen_start"), 0, 1]),
    ...section(10, [2, 4, 0, 0x41, version, 0x0b, 2, 0, 0x0b]),
  ]);
}

/** A module of another program, with a function of another name. */
function otherModule(): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    1, 5, 1, 0x60, 0, 1, 0x7f, // type () -> i32
    3, 2, 1, 0,
    7, 8, 1, 4, ...new TextEncoder().encode("main"), 0, 0,
    10, 6, 1, 4, 0, 0x41, 9, 0x0b,
  ]);
}

/** As `moduleWithAbi`, but with a function that calls an import before it returns the version. */
function moduleWithImport(version: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    1, 8, 2, 0x60, 0, 1, 0x7f, 0x60, 0, 0, // types () -> i32 and () -> ()
    2, 7, 1, 1, 0x6d, 1, 0x66, 0, 1, // the import m.f
    3, 2, 1, 0,
    7, 14, 1, 10, ...new TextEncoder().encode("abiVersion"), 0, 1,
    10, 8, 1, 6, 0, 0x10, 0, 0x41, version, 0x0b,
  ]);
}

/** The library as after loading a page: the state of the initialization is that of its modules. */
let zxcjs: typeof import("../src/node.js");
beforeEach(async () => {
  vi.resetModules();
  zxcjs = await import("../src/node.js");
});

const codeOf = async (action: () => unknown) => {
  try {
    await action();
    return "none";
  } catch (error) {
    return error instanceof zxcjs.GeoZxError ? error.code : String(error);
  }
};
const works = () => new zxcjs.Graph().snapshot().vertices.length === 0;

it("can be initialized after a file of another version", async () => {
  for (const version of [10, 12]) {
    expect(await codeOf(() => zxcjs.init(moduleWithAbi(version)))).toBe("IncompatibleWasm");
    expect(await codeOf(works)).toBe("NotInitialized");
  }
  await zxcjs.init(bundled);
  expect(works()).toBe(true);
});

it("can be initialized after a file that is damaged or belongs to something else", async () => {
  const empty = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  expect(await codeOf(() => zxcjs.init(empty))).toBe("IncompatibleWasm");
  expect(await codeOf(() => zxcjs.init(otherModule()))).toBe("IncompatibleWasm");
  expect(await codeOf(() => zxcjs.init(bundled.subarray(0, 1000)))).toContain("CompileError");
  const missing = new Response("", { status: 404, statusText: "Not Found" });
  expect(await codeOf(() => zxcjs.init(missing))).toContain("failed to fetch : 404 Not Found");
  expect(await codeOf(works)).toBe("NotInitialized");
  await zxcjs.init();
  expect(works()).toBe(true);
});

it("initializes once for calls at the same time", async () => {
  await Promise.all([zxcjs.init(), zxcjs.init(), zxcjs.init()]);
  const graph = new zxcjs.Graph();
  graph.addVertex({ type: "Z" });
  await zxcjs.init();
  expect(graph.snapshot().vertices.length).toBe(1);
});

it.each([
  ["a compiled module", () => new WebAssembly.Module(bundled)],
  ["a response", () => new Response(bundled, { headers: { "Content-Type": "application/wasm" } })],
  ["a response of another type", () => new Response(bundled)],
  ["a URL", () => new URL(`data:application/wasm;base64,${bundled.toString("base64")}`)],
  ["an array buffer", () => Uint8Array.from(bundled).buffer],
])("takes %s", async (_, source) => {
  await zxcjs.init(source());
  expect(works()).toBe(true);
});

it("reads the version of a module whose function calls an import", async () => {
  await expect(zxcjs.init(moduleWithImport(8))).rejects.toThrowError("expected ABI 11, got 8");
});

it("fetches the bundled file by default in browsers", async () => {
  vi.resetModules();
  const browser = await import("../src/index.js");
  const fetched: string[] = [];
  vi.stubGlobal("fetch", async (url: URL) => {
    fetched.push(url.href);
    return new Response(bundled, { headers: { "Content-Type": "application/wasm" } });
  });
  try {
    await browser.init();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(fetched).toEqual([new URL("../src/backend/wasm/geozx_wasm_bg.wasm", import.meta.url).href]);
  expect(new browser.Graph().snapshot().vertices).toEqual([]);
});

it("every way into the module needs the initialization", async () => {
  const { analysis, Circuit, Graph, io, optimize, spectrum } = zxcjs;
  const circuit = new Circuit(2).add("cx", [0, 1]);
  const calls: [string, () => unknown][] = [
    ["Graph", () => new Graph()],
    ["toGraph", () => circuit.toGraph()],
    ["parseGraph", () => io.parseGraph('{"version":2,"vertices":[],"edges":[]}')],
    ["phases", () => optimize.phases(circuit)],
    ["route", () => optimize.route(circuit, [[0, 1]])],
    ["basicGates", () => optimize.basicGates(circuit)],
    ["local", () => optimize.local(circuit)],
    ["teleport", () => optimize.teleport(circuit)],
    ["reduceT", () => optimize.reduceT(circuit)],
    ["pauliRotations", () => optimize.pauliRotations(circuit)],
    ["equivalence", () => analysis.equivalence(circuit, circuit)],
    ["amplitude", () => analysis.amplitude(circuit, [0, 0], [0, 0])],
    ["cssState", () => spectrum.cssState([[1, 1]], [[0], [1]])],
    ["graphState", () => spectrum.graphState([[0, 1], [1, 0]], [[0], [1]])],
  ];
  for (const [name, call] of calls) expect(await codeOf(call), name).toBe("NotInitialized");
  await zxcjs.init();
  for (const [name, call] of calls) expect(await codeOf(call), name).toBe("none");
});
