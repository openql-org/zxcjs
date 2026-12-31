// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// What the library does with values and errors that `geozx` gives rarely or never. The functions of
// the generated module are replaced here, so that they return them.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { circuits } from "../src/backend/runtime.js";
import {
  WasmCircuitGraph,
  WasmGraph,
  WasmLocated,
  WasmLocatedCircuit,
  WasmReduced,
} from "../src/backend/wasm/geozx_wasm.js";
import { multiplyAngles, powerAngle, rational } from "../src/circuit/angle.js";
import { fromWasm } from "../src/errors.js";
import {
  Circuit,
  flow,
  geometry,
  GeoZxError,
  Graph,
  init,
  optimize,
  rewrite,
  simplify,
  spectrum,
} from "../src/node.js";
import { type RawReport, toReport } from "../src/records.js";
import { expectCode, phase } from "./helpers.js";

beforeAll(() => init());
afterEach(() => vi.restoreAllMocks());

/** A panic in Rust reaches JavaScript as an error of this type. */
const panic = () => {
  throw new WebAssembly.RuntimeError("unreachable");
};

function wire(): Graph {
  const graph = new Graph({ dimension: 1 });
  const site = graph.addSite([0]);
  const [i, z, o] = graph.addVertices([
    { type: "boundary", site }, { type: "Z", site }, { type: "boundary", site },
  ]) as [never, never, never];
  graph.addEdges([{ source: i, target: z }, { source: z, target: o }]);
  graph.setBoundaries({ inputs: [i], outputs: [o] });
  return graph;
}

function located() {
  const graph = wire();
  return geometry.normalizeAt(graph, graph.snapshot().sites[0]?.id as never);
}

describe("errors of the boundary", () => {
  it("are read from their text", () => {
    expect(fromWasm("UnknownEdge|no edge 7")).toMatchObject({
      code: "UnknownEdge", message: "UnknownEdge: no edge 7",
    });
    const known = new GeoZxError("Disposed", "gone");
    expect(fromWasm(known)).toBe(known);
  });

  it("are internal errors in any other form", () => {
    const error = new Error("unreachable");
    expect(fromWasm(error)).toMatchObject({ code: "Internal", message: "Internal: unreachable", cause: error });
    expect(fromWasm("no separator")).toMatchObject({ code: "Internal", message: "Internal: no separator" });
    expect(fromWasm("|no code")).toMatchObject({ code: "Internal" });
    expect(fromWasm(7)).toMatchObject({ code: "Internal", message: "Internal: 7", cause: 7 });
  });
});

describe("after a panic", () => {
  it("a graph refuses all operations and is not freed", () => {
    const graph = wire();
    const free = vi.spyOn(WasmGraph.prototype, "free");
    vi.spyOn(WasmGraph.prototype, "validate").mockImplementation(panic);
    expectCode(() => graph.validate(), "Internal");
    vi.mocked(WasmGraph.prototype.validate).mockRestore();
    expect(() => graph.validate()).toThrowError("unusable after an earlier internal error");
    graph.dispose();
    expect(free).not.toHaveBeenCalled();
    expect(() => wire().validate()).not.toThrow();
  });

  it("a located diagram refuses all operations and is not freed", () => {
    const diagram = located();
    const free = vi.spyOn(WasmLocated.prototype, "free");
    vi.spyOn(WasmLocated.prototype, "semantics").mockImplementation(panic);
    expectCode(() => diagram.semantics, "Internal");
    expectCode(() => diagram.toGraph(), "Disposed");
    diagram.dispose();
    expect(free).not.toHaveBeenCalled();
  });
});

describe("results without a diagram", () => {
  it("are internal errors", () => {
    vi.spyOn(WasmCircuitGraph.prototype, "takeGraph").mockReturnValue(undefined);
    expect(() => new Circuit(1).toGraph()).toThrowError("no diagram");
    expectCode(() => new Circuit(1).toGraph(), "Internal");
    vi.spyOn(WasmReduced.prototype, "takeGraph").mockReturnValue(undefined);
    expect(() => simplify.reduce(wire())).toThrowError("no diagram");
    expectCode(() => simplify.reduce(wire()), "Internal");
  });

  it("free the handle of a translated circuit", () => {
    const free = vi.spyOn(WasmCircuitGraph.prototype, "free");
    const { graph } = new Circuit(1).toGraph();
    expect(free).toHaveBeenCalledTimes(1);
    graph.dispose();
  });

  it("free the handle of a simplified diagram", () => {
    const free = vi.spyOn(WasmReduced.prototype, "free");
    const { graph } = simplify.reduce(new Circuit(1).toGraph().graph);
    expect(free).toHaveBeenCalledTimes(1);
    graph.dispose();
  });

  it("free the extracted circuit when its diagram cannot be made", () => {
    const diagram = located();
    const free = vi.spyOn(WasmLocatedCircuit.prototype, "free");
    vi.spyOn(WasmLocatedCircuit.prototype, "toGraph").mockImplementation(() => {
      throw "ArithmeticOverflow|too large";
    });
    expectCode(() => diagram.extract(), "ArithmeticOverflow");
    expect(free).toHaveBeenCalledTimes(1);
    diagram.dispose();
  });
});

describe("values that are passed on", () => {
  it("the scalar of pauliRotations", () => {
    // For the circuits that the library accepts, the whole difference is in `factor`.
    const actual = circuits.rotations;
    vi.spyOn(circuits, "rotations").mockImplementation((...args) =>
      JSON.stringify({ ...JSON.parse(actual(...args)), scalar: ["1", "-2", "3", "0", "5"] }),
    );
    expect(optimize.pauliRotations(new Circuit(1).add("t", [0])).scalar).toEqual({
      coefficients: [1n, -2n, 3n, 0n], exponent: 5,
    });
  });

  it("the tolerance of a rewrite step", () => {
    const one = ["1", "0", "0", "0", "0"];
    const factor = ["0", "0", "1"];
    const raw = {
      rule: "ZX_IDENTITY", involvedVertices: [], involvedEdges: [], removedVertices: [],
      removedEdges: [], addedEdges: [], scalarBefore: one, scalarAfter: one,
      factorBefore: factor, factorAfter: factor, relation: { type: "unchanged" },
      removedTerms: [], addedTerms: [], semantics: "exact", numericalTolerance: "1e-9",
    } as unknown as RawReport;
    expect(toReport(raw).numericalTolerance).toBe("1e-9");
    expect(toReport({ ...raw, numericalTolerance: null })).not.toHaveProperty("numericalTolerance");
  });
});

it("frees the memory of every object at the end of a `using` block", () => {
  const graph = wire();
  const [match] = rewrite.findMatches(graph, "ZX_IDENTITY") as [rewrite.RewriteMatch];
  match[Symbol.dispose]();
  expectCode(() => rewrite.apply(graph, match), "Disposed");
  match.dispose();

  const diagram = located();
  diagram[Symbol.dispose]();
  expectCode(() => diagram.toGraph(), "Disposed");

  const state = spectrum.cssState([[1, 1]], [[0], [1]]);
  state[Symbol.dispose]();
  expectCode(() => state.log2CutRank([true, false]), "Disposed");

  const { graph: plain } = new Circuit(1).add("p", [0], [phase(1, 4)]).toGraph();
  simplify.graphLike(plain);
  const pattern = flow.extractPattern(plain);
  pattern[Symbol.dispose]();
  expectCode(() => pattern.correctedBranch([]), "Disposed");

  graph[Symbol.dispose]();
  expectCode(() => graph.validate(), "Disposed");
});

it("angles are exact below 2^256 and floating-point from there on", () => {
  const plain = (numerator: bigint, denominator = 1n) => ({ plain: rational(numerator, denominator), pi: rational(0n) });
  const half = 1n << 128n;
  // (2^128 + 1)(2^128 - 1) = 2^256 - 1
  expect(multiplyAngles(plain(half + 1n), plain(half - 1n))).toEqual(plain((1n << 256n) - 1n));
  expect(multiplyAngles(plain(1n, half + 1n), plain(1n, half - 1n))).toEqual(plain(1n, (1n << 256n) - 1n));
  expect(powerAngle(plain(3n, 2n), plain(0n))).toEqual(plain(1n));
  expect(powerAngle(plain(3n, 2n), plain(2n))).toEqual(plain(9n, 4n));
  expect(multiplyAngles(plain(half), plain(half))).toBe(2 ** 256);
  expect(multiplyAngles(plain(-half), plain(half))).toBe(-(2 ** 256));
  expect(multiplyAngles(plain(1n, half), plain(1n, half))).toBe(2 ** -256);
});
