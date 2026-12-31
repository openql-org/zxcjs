// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Conditions that the doc comments state and that are easy to misread.
import { beforeAll, describe, expect, it } from "vitest";
import { type EdgeType, flow, geometry, Graph, init, quantitative, rewrite, type VertexType } from "../src/node.js";
import { expectCode, graphLike, phase } from "./helpers.js";

beforeAll(() => init());

describe("rules", () => {
  it("fuse spiders joined by one plain edge only", () => {
    const matches = (edges: EdgeType[], loop?: EdgeType) => {
      const g = new Graph();
      const [a, b] = [g.addVertex({ type: "Z" }), g.addVertex({ type: "Z" })];
      for (const type of edges) g.addEdge(a, b, type);
      if (loop) g.addEdge(a, a, loop);
      return rewrite.findMatches(g, "ZX_Z_FUSION").length;
    };
    expect(matches(["plain"])).toBe(1);
    expect([matches(["plain", "plain"]), matches(["plain", "hadamard"])]).toEqual([0, 0]);
    expect([matches(["plain"], "plain"), matches(["plain"], "hadamard")]).toEqual([0, 0]);
  });

  it("join transports at an identity vertex only", () => {
    const matches = (type: VertexType) => {
      const g = new Graph({ dimension: 1 });
      const [a, v, b] = [0, 1, 2].map((x, i) => g.addVertex({ type: i === 1 ? type : "Z", site: g.addSite([x]) }));
      g.addTransport(a as never, v as never);
      g.addTransport(v as never, b as never);
      return (["GEO_TRANSPORT_DIRECT", "ZX_IDENTITY"] as const).map((r) => rewrite.findMatches(g, r).length);
    };
    expect([matches("identity"), matches("Z")]).toEqual([[1, 0], [0, 0]]);
  });

  it("bound the cost of the changed transports, not of the diagram", () => {
    const g = new Graph({ dimension: 1 });
    const [a, b, c] = [0, 2, 8].map((x) => g.addSite([x])) as [never, never, never];
    const ends = [a, b, a, c].map((site) => g.addVertex({ type: "boundary", site })) as never[];
    const middle = g.addVertex({ type: "Z", phase: phase(1, 4), site: b });
    g.addTransport(ends[0] as never, middle);
    g.addEdge(middle, ends[1] as never);
    const other = g.addVertex({ type: "Z", site: a });
    g.addEdge(ends[2] as never, other);
    g.addTransport(other, ends[3] as never);
    const extra = g.addVertex({ type: "X", site: c });
    g.addTransport(extra, middle);
    g.setBoundaries({ inputs: [ends[0], ends[2]] as never[], outputs: [ends[1], ends[3]] as never[] });
    // The leaf at distance 6 moves to the site at distance 2. The transports of lengths 2 and 8 stay.
    const [match] = rewrite.findMatches(g, "GEO_RELOCATE").filter(({ vertices }) => vertices.includes(extra));
    const { rewrite: step, costs } = quantitative.apply(g, match as rewrite.RewriteMatch);
    expect([costs.before.value, costs.after.value, geometry.wireCost(g).value]).toEqual([16, 12, 12]);
    const { relation } = step.cost;
    if (relation.type !== "intervalBound") throw new Error(relation.type);
    expect(relation.beforeLower).toBeCloseTo(6, 12);
    expect(relation.afterUpper).toBeCloseTo(2, 12);
  });
});

describe("flows", () => {
  it("are gflows for validateGflow only when they are focused", () => {
    const quarter = Array.from({ length: 4 }, () => phase(1, 4));
    const { graph, v } = graphLike(quarter, [[0, 1], [1, 2], [2, 3]], [0], [3]);
    const [a, b, c, d] = v as unknown as [never, never, never, never];
    const layers = [[d], [c], [b], [a]];
    const plain = { layers, corrections: new Map([[a, [b]], [b, [c]], [c, [d]]]) };
    const focused = { layers, corrections: new Map([[a, [b, d]], [b, [c]], [c, [d]]]) };
    expectCode(() => flow.validateGflow(graph, plain), "InvalidGFlow");
    flow.validateGflow(graph, focused);
    const all = flow.xyMeasurements(graph);
    expect([...all.values()]).toEqual(["XY", "XY", "XY"]);
    flow.validatePauliFlow(graph, all, plain);
    expectCode(() => flow.findPauliFlow(graph, new Map([...all, [a, "YZ"]])), "InvalidMeasurementLabels");
  });
});

describe("Pauli errors and webs", () => {
  it("give Y the direction away from its end", () => {
    const g = new Graph();
    const [a, b] = [g.addVertex({ type: "boundary" }), g.addVertex({ type: "boundary" })];
    const edge = g.addEdge(a, b);
    g.setBoundaries({ inputs: [a], outputs: [b] });
    // From the output to the input the operator is the transpose, and that of Y is -Y.
    for (const [axis, sign] of [["X", 0], ["Y", 2], ["Z", 0]] as const) {
      const at = (end: "source" | "target") => flow.propagate(g, [{ edge, axis, end }]).boundary;
      expect(at("source")).toEqual({ outputs: [axis], inputs: ["I"], phase: 0 });
      expect(at("target")).toEqual({ outputs: [axis], inputs: ["I"], phase: sign });
    }
  });

  it("show by a region with the phase 2 that a diagram is zero", () => {
    // The number 1 + exp(iπ)
    const g = new Graph();
    g.addEdge(g.addVertex({ type: "Z" }), g.addVertex({ type: "Z", phase: phase(1) }));
    expect(g.evaluate().data[0]?.coefficients).toEqual([0n, 0n, 0n, 0n]);
    expect(flow.pauliWebs(g).regions.map(({ boundary }) => boundary.phase)).toContain(2);
  });
});
