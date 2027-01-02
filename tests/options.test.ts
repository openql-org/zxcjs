// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { beforeAll, describe, expect, it } from "vitest";
import * as zxcjs from "../src/node.js";
import { expectCode, phase } from "./helpers.js";

const { analysis, Circuit, flow, geometry, Graph, init, io, optimize, quantitative, rewrite, simplify, spectrum } = zxcjs;

beforeAll(() => init());

it("exports only the documented functions", () => {
  expect(Object.keys(zxcjs).sort()).toEqual([
    "Circuit", "GeoZxError", "Graph", "MeasurementPattern", "analysis", "flow", "geometry", "init", "io",
    "optimize", "quantitative", "rewrite", "simplify", "spectrum",
  ]);
  const members = (module: object) => Object.keys(module).sort();
  expect(members(analysis)).toEqual(["amplitude", "closedValue", "equivalence", "graphEquivalence"]);
  expect(members(flow)).toEqual([
    "MeasurementPattern", "extractPattern", "findGflow", "findPauliFlow", "pauliWebs", "propagate",
    "validateGflow", "validatePauliFlow", "xyMeasurements",
  ]);
  expect(members(geometry)).toEqual([
    "LocatedDiagram", "embedAt", "forget", "isometricEmbed", "normalizeAt", "wireCost",
  ]);
  expect(members(io)).toEqual([
    "parseCircuit", "parseGraph", "parseQasm", "parseQc", "parseQuipper", "writeGraph", "writeQasm", "writeQc",
    "writeQuipper",
  ]);
  expect(members(optimize)).toEqual([
    "basicGates", "extract", "local", "pauliRotations", "phases", "reduceT", "route", "teleport",
  ]);
  expect(members(quantitative)).toEqual(["apply", "compare", "compareCosts", "run", "semanticEqual"]);
  expect(members(rewrite)).toEqual([
    "GEOMETRIC_RULES", "RewriteMatch", "ZX_RULES", "apply", "findMatches", "localComplement", "pivot", "reduce", "run",
  ]);
  expect(members(simplify)).toEqual([
    "basic", "clifford", "graphLike", "hadamard", "identity", "phaseGadgets", "reduce", "spider", "transport",
  ]);
  expect(members(spectrum)).toEqual(["LabelProduct", "PlacedState", "cssState", "fromGraph", "graphState"]);
});

describe("names of options", () => {
  /** A circuit whose diagram is graph-like and can be simplified. */
  const circuit = () => new Circuit(2).add("h", [0]).add("cx", [0, 1]).add("t", [1]);
  const diagram = () => {
    const { graph } = circuit().toGraph();
    simplify.graphLike(graph);
    return graph;
  };
  const inPlane = () => geometry.embedAt(diagram(), [0, 0]);
  const located = () => geometry.normalizeAt(inPlane(), 0n as never);
  const pattern = () => flow.extractPattern(diagram());
  const state = () => spectrum.cssState([[1, 1]], [[0], [1]]);
  const match = (graph: zxcjs.Graph) => rewrite.findMatches(graph, "ZX_Z_FUSION")[0] as zxcjs.rewrite.RewriteMatch;
  const fusible = () => new Circuit(1).add("t", [0]).add("t", [0]).toGraph().graph;
  const outcomes = (p: zxcjs.MeasurementPattern) => p.measurements.map(() => false);
  const found = (graph: zxcjs.Graph) => {
    const search = flow.findGflow(graph);
    if (!search.found) throw new Error("no flow");
    return search.flow;
  };
  const foundPauli = (graph: zxcjs.Graph) => {
    const search = flow.findPauliFlow(graph);
    if (!search.found) throw new Error("no flow");
    return search.flow;
  };

  /** Every function that takes options, called with the given ones. */
  const calls: Record<string, (options: any) => unknown> = {
    "new Graph": (o) => new Graph(o),
    "graph.evaluate": (o) => diagram().evaluate(o),
    "graph.evaluateApproximate": (o) => diagram().evaluateApproximate(o),
    "new Circuit": (o) => new Circuit(1, o),
    "circuit.toGraph": (o) => circuit().toGraph(o),
    "analysis.equivalence": (o) => analysis.equivalence(circuit(), circuit(), o),
    "analysis.amplitude": (o) => analysis.amplitude(circuit(), [0, 0], [0, 0], o),
    "analysis.closedValue": (o) => analysis.closedValue(new Graph(), o),
    "analysis.graphEquivalence": (o) => analysis.graphEquivalence(diagram(), diagram(), o),
    "flow.findGflow": (o) => flow.findGflow(diagram(), o),
    "flow.validateGflow": (o) => {
      const graph = diagram();
      flow.validateGflow(graph, found(graph), o);
    },
    "flow.xyMeasurements": (o) => flow.xyMeasurements(diagram(), o),
    "flow.findPauliFlow": (o) => flow.findPauliFlow(diagram(), undefined, o),
    "flow.validatePauliFlow": (o) => {
      const graph = diagram();
      flow.validatePauliFlow(graph, flow.xyMeasurements(graph), foundPauli(graph), o);
    },
    "flow.pauliWebs": (o) => flow.pauliWebs(diagram(), o),
    "flow.propagate": (o) => flow.propagate(diagram(), [], o),
    "flow.extractPattern": (o) => flow.extractPattern(diagram(), o),
    "pattern.correctedBranch": (o) => { const p = pattern(); return p.correctedBranch(outcomes(p), o); },
    "pattern.uncorrectedBranch": (o) => { const p = pattern(); return p.uncorrectedBranch(outcomes(p), o); },
    "geometry.normalizeAt": (o) => geometry.normalizeAt(inPlane(), 0n as never, o),
    "located.clifford": (o) => located().clifford(o),
    "located.findGflow": (o) => located().findGflow(o),
    "located.findPauliFlow": (o) => located().findPauliFlow(undefined, o),
    "located.extract": (o) => located().extract(o),
    "io.parseQasm": (o) => io.parseQasm("OPENQASM 2.0; qreg q[1];", o),
    "io.parseQc": (o) => io.parseQc(".v a\nBEGIN\nEND", o),
    "io.parseQuipper": (o) => io.parseQuipper("Inputs: none\nOutputs: none", o),
    "io.parseCircuit": (o) => io.parseCircuit("OPENQASM 2.0; qreg q[1];", o),
    "io.writeQuipper": (o) => io.writeQuipper(circuit(), o),
    "optimize.basicGates": (o) => optimize.basicGates(circuit(), o),
    "optimize.extract": (o) => optimize.extract(diagram(), o),
    "optimize.local": (o) => optimize.local(circuit(), o),
    "optimize.pauliRotations": (o) => optimize.pauliRotations(circuit(), o),
    "optimize.phases": (o) => optimize.phases(circuit(), o),
    "optimize.reduceT": (o) => optimize.reduceT(circuit(), o),
    "optimize.route": (o) => optimize.route(circuit(), [[0, 1]], o),
    "optimize.teleport": (o) => optimize.teleport(circuit(), o),
    "quantitative.semanticEqual": (o) => quantitative.semanticEqual(diagram(), diagram(), o),
    "quantitative.compareCosts": (o) => quantitative.compareCosts(diagram(), diagram(), o),
    "quantitative.compare": (o) => quantitative.compare(diagram(), diagram(), o),
    "quantitative.apply": (o) => { const g = fusible(); return quantitative.apply(g, match(g), o); },
    "quantitative.run": (o) => quantitative.run(fusible(), rewrite.ZX_RULES, o),
    "rewrite.apply": (o) => { const g = fusible(); return rewrite.apply(g, match(g), o); },
    "rewrite.run": (o) => rewrite.run(fusible(), rewrite.ZX_RULES, o),
    "rewrite.localComplement": (o) => {
      const g = new Graph();
      return rewrite.localComplement(g, g.addVertex({ type: "Z", phase: phase(1, 2) }), o);
    },
    "rewrite.pivot": (o) => {
      const g = new Graph();
      const [a, b] = g.addVertices([{ type: "Z" }, { type: "Z" }]) as [zxcjs.VertexId, zxcjs.VertexId];
      g.addEdge(a, b, "hadamard");
      return rewrite.pivot(g, a, b, o);
    },
    "rewrite.reduce": (o) => rewrite.reduce(diagram(), o),
    "simplify.basic": (o) => simplify.basic(fusible(), o),
    "simplify.clifford": (o) => simplify.clifford(diagram(), o),
    "simplify.graphLike": (o) => simplify.graphLike(fusible(), o),
    "simplify.phaseGadgets": (o) => simplify.phaseGadgets(diagram(), o),
    "simplify.reduce": (o) => simplify.reduce(diagram(), o),
    "spectrum.graphState": (o) => spectrum.graphState([[0]], undefined, o),
    "spectrum.cssState": (o) => spectrum.cssState([[1]], undefined, o),
    "spectrum.fromGraph": (o) => spectrum.fromGraph(new Graph(), o),
    "labels.twoErrorBound": (o) =>
      new spectrum.LabelProduct([{ dimension: 1, points: [0] }], [[0]]).twoErrorBound([1n], [0n], o),
    "state.log2CutRank": (o) => state().log2CutRank([true, false], o),
    "state.projectionIntegral": (o) => state().projectionIntegral([1], o),
    "state.estimate": (o) => state().estimate(o),
  };

  it.each(Object.entries(calls))("%s rejects unknown ones", (_, call) => {
    expect(() => call({})).not.toThrow();
    expect(() => call({ maxStep: 1 })).toThrowError('InvalidArgument: unknown option "maxStep"');
  });

  const limits = { maxEdges: 1000, maxEntries: 100_000, maxWork: 10_000_000 };
  const exact = { verification: "exact", limits };
  const size = { maxQubits: 9, maxGates: 999 };
  const work = { maxWork: 10_000_000 };
  const parse = {
    approximateAngles: true, ignoreFinalMeasurements: true, maxGates: 9, zeroAncillas: true, subroutine: undefined,
  };
  const rank = { maxEntries: 99, ...work };
  const projection = { ...rank, maxFactors: 9, maxDimension: 9, maxDirections: 9999, maxCutEvaluations: 9999 };
  const cost = { tolerance: { absolute: 1, relative: 0 } };
  /** All options that the declarations give each function. */
  const all: Record<string, object> = {
    "new Graph": { dimension: 1 },
    "graph.evaluate": limits,
    "graph.evaluateApproximate": limits,
    "new Circuit": { inputs: [0] },
    "circuit.toGraph": { maxVertices: 99 },
    "analysis.equivalence": { ...size, ...work },
    "analysis.amplitude": { ...size, ...work, maxTerms: 9 },
    "analysis.closedValue": { ...work, maxTerms: 9 },
    "analysis.graphEquivalence": { ...work, maxTerms: 9 },
    "flow.findGflow": { maxVertices: 99, ...work },
    "flow.validateGflow": { maxVertices: 99, ...work },
    "flow.xyMeasurements": { maxVertices: 99, ...work },
    "flow.findPauliFlow": { maxVertices: 99, ...work },
    "flow.validatePauliFlow": { maxVertices: 99, ...work },
    "flow.pauliWebs": work,
    "flow.propagate": work,
    "flow.extractPattern": { ...exact, ...work, maxVertices: 99, maxFlowWork: 1_000_000, maxOperations: 9999 },
    "pattern.correctedBranch": { maxVertices: 999 },
    "pattern.uncorrectedBranch": { maxVertices: 999 },
    "geometry.normalizeAt": { ...exact, maxVertices: 99, maxEdges: 99, maxSteps: 99 },
    "located.clifford": { ...exact, maxSteps: 9 },
    "located.findGflow": { maxVertices: 99, ...work },
    "located.findPauliFlow": { maxVertices: 99, ...work },
    "located.extract": { ...exact, ...work, maxVertices: 99, maxGates: 99 },
    "io.parseQasm": parse,
    "io.parseQc": parse,
    "io.parseQuipper": parse,
    "io.parseCircuit": parse,
    "io.writeQuipper": { approximateAngles: true },
    "optimize.basicGates": { ...size, ancillas: 1 },
    "optimize.extract": { ...exact, ...size, ...work },
    "optimize.local": size,
    "optimize.pauliRotations": { ...size, ...work, window: 9 },
    "optimize.phases": { ...exact, ...size, ...work, policy: "always" },
    "optimize.reduceT": { ...size, ...work, verification: "exact" },
    "optimize.route": { ...exact, ...size, ...work, directed: true },
    "optimize.teleport": { ...exact, ...size, ...work },
    "quantitative.semanticEqual": limits,
    "quantitative.compareCosts": cost,
    "quantitative.compare": { ...cost, limits },
    "quantitative.apply": { ...cost, limits },
    "quantitative.run": { ...cost, limits, maxSteps: 9 },
    "rewrite.apply": exact,
    "rewrite.run": { ...exact, ...work, maxSteps: 9 },
    "rewrite.localComplement": exact,
    "rewrite.pivot": exact,
    "rewrite.reduce": { ...exact, maxSteps: 9 },
    "simplify.basic": { ...exact, ...work, maxSteps: 9 },
    "simplify.clifford": { ...exact, maxSteps: 9 },
    "simplify.graphLike": { ...exact, maxVertices: 99, maxEdges: 99, maxSteps: 99 },
    "simplify.phaseGadgets": { ...exact, ...work, maxVertices: 99, maxEdges: 99, maxSteps: 99 },
    "simplify.reduce": { ...exact, ...work, maxSteps: 99, level: "clifford" },
    "spectrum.graphState": rank,
    "spectrum.cssState": rank,
    "spectrum.fromGraph": rank,
    "labels.twoErrorBound": { maxEntries: 99 },
    "state.log2CutRank": rank,
    "state.projectionIntegral": projection,
    "state.estimate": { ...projection, planarDirections: 9, gaussianSamples: 9, seed: 1n },
  };

  it("accept all that are declared", () => {
    expect(Object.keys(all)).toEqual(Object.keys(calls));
    for (const [name, options] of Object.entries(all)) {
      expect(() => calls[name]?.(options), name).not.toThrow();
    }
  });

  it("are named by the errors for their limits", () => {
    const named = new Set<string>();
    const check = (call: string, options: object, limit: string) => {
      try {
        calls[call]?.(options);
      } catch (error) {
        expect(error, call).toBeInstanceOf(zxcjs.GeoZxError);
        const { code, limit: actual } = error as zxcjs.GeoZxError;
        expect([call, code, actual]).toEqual([call, expect.stringMatching(/Limit$/), limit]);
        named.add(`${call} ${limit}`);
      }
    };
    for (const [call, options] of Object.entries(all)) {
      for (const limit of Object.keys(options).filter((name) => name.startsWith("max"))) {
        check(call, { ...options, [limit]: 0 }, limit);
      }
      if (!("limits" in options)) continue;
      for (const limit of Object.keys(limits)) {
        check(call, { ...options, limits: { ...limits, [limit]: 0 } }, limit);
      }
    }
    expect([...named]).toEqual(expect.arrayContaining([
      "graph.evaluate maxEdges", "circuit.toGraph maxVertices", "analysis.equivalence maxGates",
      "analysis.graphEquivalence maxWork", "flow.extractPattern maxFlowWork", "flow.extractPattern maxWork",
      "flow.extractPattern maxOperations", "simplify.graphLike maxSteps", "state.estimate maxCutEvaluations",
    ]));
  });

  it("are checked in nested objects", () => {
    const nested = 'unknown option "maxEntry"; the options are maxEdges, maxEntries, maxWork';
    for (const [name, options] of Object.entries(all)) {
      if (!("limits" in options)) continue;
      expect(() => calls[name]?.({ limits: { maxEntry: 1 } }), name).toThrowError(nested);
    }
    const tolerance = { absolute: 0, relative: 0, relativ: 1 };
    expectCode(() => calls["quantitative.compare"]?.({ tolerance }), "InvalidArgument");
  });

  it("are checked for vertices, edges and errors", () => {
    const graph = new Graph();
    const misspelled = { type: "Z", phse: phase(1, 4) } as zxcjs.VertexOptions;
    expect(() => graph.addVertex(misspelled)).toThrowError('unknown option "phse"');
    expect(() => graph.addVertices([{ type: "Z" }, misspelled])).toThrowError('unknown option "phse"');
    expect(graph.snapshot().vertices).toEqual([]);
    const [a, b] = graph.addVertices([{ type: "Z" }, { type: "Z" }]) as [zxcjs.VertexId, zxcjs.VertexId];
    const edge = { source: a, target: b, tpye: "hadamard" } as zxcjs.EdgeOptions;
    expect(() => graph.addEdges([edge])).toThrowError('unknown option "tpye"');
    const id = graph.addEdge(a, b);
    const error = { edge: id, axis: "X", ends: "target" } as zxcjs.flow.PauliError;
    expect(() => flow.propagate(graph, [error])).toThrowError('unknown option "ends"');
  });

  it("allow the vertices and edges of a snapshot", () => {
    const { graph } = circuit().toGraph();
    const { vertices, edges } = graph.snapshot();
    graph.setLayout(vertices[0]?.id as zxcjs.VertexId, { x: 1, y: 2 });
    const copy = new Graph();
    expect(copy.addVertices(graph.snapshot().vertices)).toEqual(vertices.map(({ id }) => id));
    copy.addEdges(edges);
    expect(copy.snapshot().vertices).toEqual(graph.snapshot().vertices);
    expect(copy.snapshot().vertices[0]?.layout).toEqual({ x: 1, y: 2 });
    expect(copy.snapshot().edges).toEqual(edges);
  });
});
