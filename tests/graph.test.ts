// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type EdgeId,
  type EdgeType,
  type ExactScalar,
  GeoZxError,
  type GeoZxErrorCode,
  geometry,
  Graph,
  init,
  type Phase,
  rewrite,
  type RewriteRule,
  simplify,
  type SiteId,
  type VertexId,
  type VertexType,
} from "../src/node.js";

const phase = (numerator: bigint, denominator = 1n): Phase => ({ numerator, denominator });

function codeOf(action: () => unknown): GeoZxErrorCode {
  try {
    action();
  } catch (error) {
    if (error instanceof GeoZxError) return error.code;
    throw error;
  }
  throw new Error("expected an error");
}

/** Flattens a scalar to `[a0, a1, a2, a3, b]` for comparison. */
const flat = (s: ExactScalar) => [...s.coefficients.map(String), String(s.exponent)];
const integer = (n: number) => [String(n), "0", "0", "0", "0"];

it("rejects use before initialization", () => {
  expect(codeOf(() => new Graph())).toBe("NotInitialized");
});

describe("after initialization", () => {
  beforeAll(async () => {
    await init();
    await init(); // a second call is allowed
  });

  /** The diagram input - vertex - output. */
  function wire(type: VertexType, p?: Phase) {
    const g = new Graph();
    const i = g.addVertex({ type: "boundary" });
    const v = g.addVertex(p ? { type, phase: p } : { type });
    const o = g.addVertex({ type: "boundary" });
    g.addEdge(i, v);
    g.addEdge(v, o);
    g.setBoundaries({ inputs: [i], outputs: [o] });
    return { g, i, v, o };
  }

  describe("exact values", () => {
    it("returns the matrices of T and H with their scalars", () => {
      const t = wire("Z", phase(1n, 4n)).g.evaluate();
      expect([t.rows, t.columns]).toEqual([2, 2]);
      expect(t.data.map(flat)).toEqual([
        integer(1),
        integer(0),
        integer(0),
        ["0", "1", "0", "0", "0"],
      ]);
      // 1/√2 = (ω - ω³) / 2
      const h = ["0", "1", "0", "-1", "1"];
      const minus = ["0", "-1", "0", "1", "1"];
      expect(wire("H").g.evaluate().data.map(flat)).toEqual([h, h, h, minus]);
    });

    it("keeps a spider without legs as a scalar", () => {
      const g = new Graph();
      g.addVertex({ type: "Z" });
      expect(g.evaluate().data.map(flat)).toEqual([integer(2)]);
      g.addVertex({ type: "Z", phase: phase(1n) });
      expect(g.evaluate().data.map(flat)).toEqual([integer(0)]);
    });

    it("normalizes phases without rounding", () => {
      const g = new Graph();
      const large = 2n ** 100n + 1n;
      const a = g.addVertex({ type: "Z", phase: phase(-1n, 4n) });
      const b = g.addVertex({ type: "X", phase: phase(1n, large) });
      const found = new Map(g.snapshot().vertices.map((v) => [v.id, v.phase]));
      expect(found.get(a)).toEqual(phase(7n, 4n));
      expect(found.get(b)).toEqual(phase(1n, large));
    });

    it("does not truncate phases that do not fit in i128", () => {
      const g = new Graph();
      const add = (p: Phase) => codeOf(() => g.addVertex({ type: "Z", phase: p }));
      expect(add(phase(2n ** 128n + 1n))).toBe("ArithmeticOverflow");
      expect(add(phase(1n, 0n))).toBe("ZeroDenominator");
      expect(add({ numerator: 0.25, denominator: 1 } as unknown as Phase)).toBe("InvalidArgument");
      expect(g.snapshot().vertices).toEqual([]);
    });

    it("rejects phases outside Clifford+T only in evaluation", () => {
      const { g } = wire("Z", phase(1n, 3n));
      g.validate();
      expect(codeOf(() => g.evaluate())).toBe("UnsupportedPhase");
      expect(codeOf(() => wire("Z").g.evaluate({ maxWork: 1 }))).toBe("EvaluationLimit");
    });
  });

  describe("diagram structure", () => {
    it("keeps parallel edges and self-loops as separate edges", () => {
      const g = new Graph();
      const [a, b] = [g.addVertex({ type: "Z" }), g.addVertex({ type: "X" })];
      const ids = [g.addEdge(a, b), g.addEdge(a, b), g.addEdge(a, a, "hadamard")];
      expect(new Set(ids).size).toBe(3);
      expect(g.snapshot().edges).toEqual([
        { id: ids[0], source: a, target: b, type: "plain" },
        { id: ids[1], source: a, target: b, type: "plain" },
        { id: ids[2], source: a, target: a, type: "hadamard" },
      ]);
    });

    it("keeps the boundary order, also after a failed change", () => {
      const g = new Graph();
      const [a, b] = [g.addVertex({ type: "boundary" }), g.addVertex({ type: "boundary" })];
      g.addEdge(a, b);
      g.setBoundaries({ inputs: [], outputs: [b, a] });
      expect(codeOf(() => g.setBoundaries({ inputs: [a], outputs: [a] }))).toBe("InvalidBoundary");
      expect(g.snapshot().outputs).toEqual([b, a]);
      g.validate();
    });

    it("rejects an incomplete diagram in validation", () => {
      const g = new Graph();
      g.addVertex({ type: "H" });
      expect(codeOf(() => g.validate())).toBe("InvalidArity");
    });

    it("never reuses a removed ID", () => {
      const { g, i, v } = wire("Z");
      const edge = g.snapshot().edges[0]?.id as EdgeId;
      g.removeVertex(v);
      expect(g.snapshot().edges).toEqual([]);
      const replacement = g.addVertex({ type: "Z" });
      expect(replacement).not.toBe(v);
      expect(codeOf(() => g.addEdge(i, v))).toBe("UnknownNode");
      expect(codeOf(() => g.removeEdge(edge))).toBe("UnknownEdge");
    });

    it("does not mistake an ID beyond 64 bits for another vertex", () => {
      const g = new Graph();
      const v = g.addVertex({ type: "Z" });
      for (const bad of [v + 2n ** 64n, -1n, Number(v)]) {
        expect(codeOf(() => g.removeVertex(bad as VertexId))).toBe("InvalidArgument");
        expect(codeOf(() => g.addVertex({ type: "Z", site: bad as SiteId }))).toBe(
          "InvalidArgument",
        );
      }
      expect(g.snapshot().vertices).toHaveLength(1);
    });
  });

  describe("space", () => {
    it("connects vertices at different sites only by transport", () => {
      const g = new Graph({ dimension: 2 });
      const [p, q] = [g.addSite([0, -0.1]), g.addSite([1e-7, 1e21])];
      const [u, v] = [
        g.addVertex({ type: "Z", site: p }),
        g.addVertex({ type: "Z", site: q }),
      ];
      expect(codeOf(() => g.addEdge(u, v))).toBe("NonLocalEdge");
      g.addTransport(u, v);
      expect(g.snapshot().sites).toEqual([
        { id: p, coordinates: [0, -0.1] },
        { id: q, coordinates: [1e-7, 1e21] },
      ]);
    });

    it("rejects invalid dimensions and coordinates", () => {
      for (const dimension of [-1, 1.5, Number.NaN, 2 ** 32]) {
        expect(codeOf(() => new Graph({ dimension }))).toBe("InvalidArgument");
      }
      const g = new Graph({ dimension: 2 });
      expect(codeOf(() => g.addSite([0]))).toBe("DimensionMismatch");
      expect(codeOf(() => g.addSite([0, Number.NaN]))).toBe("NonFiniteCoordinate");
      expect(codeOf(() => g.addSite(["0", 1] as unknown as number[]))).toBe("InvalidArgument");
      expect(codeOf(() => g.addVertex({ type: "Z" }))).toBe("InvalidArgument");
      expect(codeOf(() => new Graph().addSite([]))).toBe("ZeroDimensionalSite");
    });

    it("does not let the layout affect results", () => {
      const { g, v } = wire("X", phase(1n, 2n));
      const before = g.evaluate();
      g.setLayout(v, { x: 3.5, y: -2 });
      expect(g.snapshot().vertices[1]?.layout).toEqual({ x: 3.5, y: -2 });
      expect(g.evaluate()).toEqual(before);
      g.setLayout(v, null);
      expect(g.snapshot().vertices[1]).not.toHaveProperty("layout");
    });
  });

  it("rejects use after disposal without affecting other graphs", () => {
    const other = wire("Z").g;
    const { g } = wire("Z");
    g.dispose();
    g.dispose();
    expect(codeOf(() => g.snapshot())).toBe("Disposed");
    other.validate();
  });

  describe("changes of several elements", () => {
    it("adds a batch in one call", () => {
      const g = new Graph();
      const [i, t, h, o] = g.addVertices([
        { type: "boundary" },
        { type: "Z", phase: phase(1n, 4n) },
        { type: "H" },
        { type: "boundary" },
      ]) as [VertexId, VertexId, VertexId, VertexId];
      const edges = g.addEdges([
        { source: i, target: t },
        { source: t, target: h },
        { source: h, target: o, type: "hadamard" },
      ]);
      g.setBoundaries({ inputs: [i], outputs: [o] });
      expect(g.snapshot().edges.map((e) => [e.id, e.type])).toEqual([
        [edges[0], "plain"],
        [edges[1], "plain"],
        [edges[2], "hadamard"],
      ]);
      expect(g.evaluate()).toEqual(wire("Z", phase(1n, 4n)).g.evaluate());
      expect([g.addVertices([]), g.addEdges([])]).toEqual([[], []]);
      // Lists with missing elements are of the wrong type, and add nothing.
      const count = g.snapshot().vertices.length;
      const missing: never[] = [];
      missing.length = 2;
      expect(() => g.addVertices(missing)).toThrow(TypeError);
      expect(() => g.addEdges(missing)).toThrow(TypeError);
      expect(g.snapshot().vertices.length).toBe(count);
    });

    it("adds nothing when one element is invalid", () => {
      const g = new Graph();
      const v = g.addVertex({ type: "Z" });
      const before = g.snapshot();
      const bad = { type: "H", phase: phase(1n) } as const;
      expect(codeOf(() => g.addVertices([{ type: "Z" }, bad]))).toBe("InvalidPhase");
      const missing = (v + 1n) as VertexId;
      expect(
        codeOf(() => g.addEdges([{ source: v, target: v }, { source: v, target: missing }])),
      ).toBe("UnknownNode");
      expect(g.snapshot()).toEqual(before);
      expect(g.addVertex({ type: "Z" })).toBe(missing);
    });

    it("clones into an independent graph with the same IDs", () => {
      const { g, v } = wire("Z", phase(1n, 4n));
      const copy = g.clone();
      expect(copy.snapshot()).toEqual(g.snapshot());
      copy.removeVertex(v);
      expect(g.snapshot().vertices).toHaveLength(3);
      g.dispose();
      expect(copy.snapshot().vertices).toHaveLength(2);
    });

    it("composes in the order of the matrix product", () => {
      const [t, h] = [wire("Z", phase(1n, 4n)).g, wire("H").g];
      // H · T = [[1, ω], [1, -ω]] / √2, where ω/√2 = (1 + ω²) / 2
      const r = ["0", "1", "0", "-1", "1"];
      const w = ["1", "0", "1", "0", "1"];
      const minus = ["-1", "0", "-1", "0", "1"];
      expect(h.compose(t).evaluate().data.map(flat)).toEqual([r, w, r, minus]);
      expect(t.compose(h).evaluate().data.map(flat)).toEqual([r, r, w, minus]);
      const pair = t.tensor(h).evaluate();
      expect(pair.data.slice(0, 4).map(flat)).toEqual([r, r, integer(0), integer(0)]);
      expect(codeOf(() => t.compose(t.tensor(t)))).toBe("BoundaryTypeMismatch");
      expect(codeOf(() => t.tensor(new Graph({ dimension: 1 })))).toBe("SpaceMismatch");
      expect(t.compose(t).evaluate()).toEqual(wire("Z", phase(1n, 2n)).g.evaluate());
    });
  });

  describe("rewriting", () => {
    /** input - Z(p) - Z(q) - output */
    function pair(p: Phase, q: Phase) {
      const g = wire("Z", p).g.compose(wire("Z", q).g);
      // Some of the phases cannot be evaluated exactly.
      simplify.identity(g, { verification: "notRequested" });
      return g;
    }

    it("fuses spiders and records the change", () => {
      const g = new Graph();
      const [i, a, b, o] = g.addVertices([
        { type: "boundary" },
        { type: "Z", phase: phase(1n, 4n) },
        { type: "Z", phase: phase(7n, 4n) },
        { type: "boundary" },
      ]) as [VertexId, VertexId, VertexId, VertexId];
      const edges = g.addEdges([
        { source: i, target: a },
        { source: a, target: b },
        { source: b, target: o },
      ]);
      g.setBoundaries({ inputs: [i], outputs: [o] });
      const [match, ...others] = rewrite.findMatches(g, "ZX_Z_FUSION");
      expect(others).toEqual([]);
      expect(match).toMatchObject({ rule: "ZX_Z_FUSION", vertices: [a, b], edges });
      const one = { coefficients: [1n, 0n, 0n, 0n], exponent: 0 };
      expect(rewrite.apply(g, match as rewrite.RewriteMatch)).toEqual({
        rule: "ZX_Z_FUSION",
        involvedVertices: [a, b],
        involvedEdges: edges,
        removedVertices: [b],
        removedEdges: [edges[1]],
        addedEdges: [],
        scalarBefore: one,
        scalarAfter: one,
        factorBefore: { sqrt2Power: 0n, phase: phase(0n) },
        factorAfter: { sqrt2Power: 0n, phase: phase(0n) },
        cost: { relation: { type: "unchanged" }, removed: [], added: [] },
        semantics: "exact",
      });
      // T†T = 1, so only the wire remains.
      expect(simplify.basic(g).steps.map((s) => s.rule)).toEqual(["ZX_IDENTITY"]);
      expect(g.snapshot().vertices.map((v) => v.id)).toEqual([i, o]);
      expect(g.evaluate().data.map(flat)).toEqual([1, 0, 0, 1].map(integer));
    });

    it("moves a vertex to another site when that lowers the cost", () => {
      const g = new Graph({ dimension: 1 });
      const [near, far] = [g.addSite([0]), g.addSite([5])] as [SiteId, SiteId];
      const v = g.addVertex({ type: "Z", site: far });
      const edges = [0, 1, 2].map(() => g.addTransport(g.addVertex({ type: "Z", site: near }), v));
      const other = g.addTransport(g.addVertex({ type: "Z", site: near }), g.addVertex({ type: "Z", site: far }));
      const [match] = rewrite.findMatches(g, "GEO_RELOCATE").filter((m) => m.vertices.length === 4);
      expect(match).toBeDefined();
      const { cost } = rewrite.apply(g, match as rewrite.RewriteMatch);
      expect(cost.relation.type).toBe("intervalBound");
      if (cost.relation.type !== "intervalBound") return;
      expect(cost.relation.beforeLower).toBeCloseTo(15, 9);
      expect(cost.relation.afterUpper).toBeCloseTo(0, 9);
      // Only the terms that change are listed, not that of the other transport.
      expect(cost.removed.map((term) => term.edge)).toEqual(edges);
      expect(cost.removed.map((term) => term.sites)).toEqual(edges.map(() => [near, far]));
      expect(cost.added).toEqual([]);
      expect(cost.removed.map((term) => term.edge)).not.toContain(other);
      expect(geometry.wireCost(g)).toEqual({ value: 5, transportCount: 1 });
      expect(g.snapshot().vertices.find((x) => x.id === v)?.site).toBe(near);
    });

    it("cancels H pairs and keeps the scalar of a closed loop", () => {
      const g = wire("H").g.compose(wire("H").g);
      expect(simplify.basic(g).stop).toBe("noMatch");
      expect(g.snapshot().edges).toHaveLength(1);

      const loop = new Graph();
      const v = loop.addVertex({ type: "identity" });
      loop.addEdge(v, v);
      simplify.identity(loop);
      expect(loop.snapshot().vertices).toEqual([]);
      expect(flat(loop.snapshot().scalar)).toEqual(integer(2)); // the trace of the identity
    });

    it("does not fuse across parallel edges", () => {
      const g = new Graph();
      const [a, b] = [g.addVertex({ type: "Z" }), g.addVertex({ type: "Z" })];
      g.addEdge(a, b);
      g.addEdge(a, b);
      expect(rewrite.findMatches(g, "ZX_Z_FUSION")).toEqual([]);
    });

    it("rejects matches that are stale, foreign or disposed", () => {
      const g = pair(phase(1n, 4n), phase(1n, 2n));
      const copy = g.clone();
      const [match] = rewrite.findMatches(g, "ZX_Z_FUSION") as [rewrite.RewriteMatch];
      expect(codeOf(() => rewrite.apply(copy, match))).toBe("InvalidArgument");
      rewrite.apply(g, match);
      const after = g.snapshot();
      expect(codeOf(() => rewrite.apply(g, match))).toBe("StaleRewriteMatch");
      expect(g.snapshot()).toEqual(after);
      match.dispose();
      match.dispose();
      expect(codeOf(() => rewrite.apply(g, match))).toBe("Disposed");
      expect(codeOf(() => rewrite.findMatches(g, "ZX_FUSION" as RewriteRule))).toBe(
        "InvalidArgument",
      );
    });

    it("changes nothing when the exact comparison is impossible", () => {
      const g = pair(phase(1n, 3n), phase(1n, 3n));
      const before = g.snapshot();
      expect(codeOf(() => simplify.spider(g))).toBe("UnsupportedPhase");
      expect(g.snapshot()).toEqual(before);
      const verification = "none" as "exact";
      expect(codeOf(() => simplify.spider(g, { verification }))).toBe("InvalidArgument");
      const { steps } = simplify.spider(g, { verification: "notRequested" });
      expect(steps.map((s) => s.semantics)).toEqual(["notRequested"]);
      const phases = g.snapshot().vertices.flatMap((v) => v.phase ?? []);
      expect(phases).toEqual([phase(2n, 3n)]);
    });

    it("stops at the step limit", () => {
      const g = wire("identity").g.compose(wire("identity").g);
      const first = simplify.identity(g, { maxSteps: 1 });
      expect([first.steps.length, first.stop]).toEqual([1, "stepLimit"]);
      expect(simplify.identity(g).stop).toBe("noMatch");
      expect(codeOf(() => simplify.identity(g, { maxSteps: 0.5 }))).toBe("InvalidArgument");
    });
  });

  describe("geometry", () => {
    it("shortens transports through an identity", () => {
      const g = new Graph({ dimension: 2 });
      const [p, q, r] = [g.addSite([0, 0]), g.addSite([3, 4]), g.addSite([6, 0])];
      const i = g.addVertex({ type: "boundary", site: p });
      const v = g.addVertex({ type: "identity", site: q });
      const o = g.addVertex({ type: "boundary", site: r });
      const edges = [g.addTransport(i, v), g.addTransport(v, o)];
      g.setBoundaries({ inputs: [i], outputs: [o] });
      expect(geometry.wireCost(g)).toEqual({ value: 10, transportCount: 2 });
      const { steps } = simplify.transport(g);
      expect(steps).toHaveLength(1);
      expect(steps[0]?.cost).toEqual({
        relation: { type: "triangleInequality", via: q },
        removed: [
          { edge: edges[0], sites: [p, q] },
          { edge: edges[1], sites: [q, r] },
        ],
        added: [{ edge: steps[0]?.addedEdges[0], sites: [p, r] }],
      });
      expect(geometry.wireCost(g)).toEqual({ value: 6, transportCount: 1 });

      const flatGraph = geometry.forget(g);
      expect(flatGraph.dimension).toBe(0);
      expect(flatGraph.snapshot().edges.map((e) => e.type)).toEqual(["plain"]);
      expect(flatGraph.evaluate()).toEqual(g.evaluate());
      expect(g.dimension).toBe(2);
    });

    it("embeds diagrams in other spaces", () => {
      const { g } = wire("X", phase(1n, 4n));
      const placed = geometry.embedAt(g, [1, 2]);
      expect(placed.dimension).toBe(2);
      expect(placed.snapshot().sites.map((s) => s.coordinates)).toEqual([[1, 2]]);
      expect(placed.evaluate()).toEqual(g.evaluate());
      const higher = geometry.isometricEmbed(placed, 3);
      expect(higher.snapshot().sites.map((s) => s.coordinates)).toEqual([[1, 2, 0]]);
      expect(codeOf(() => geometry.isometricEmbed(higher, 2))).toBe("InvalidEmbeddingDimension");
      expect(codeOf(() => geometry.embedAt(placed, [0]))).toBe("ExpectedOrdinaryZx");
      // Sites added after an embedding get new IDs.
      expect(higher.addSite([0, 0, 1])).not.toBe(higher.snapshot().sites[0]?.id);
    });
  });

  describe("agreement with calling geozx directly", () => {
    type Matrix = { data: string[][] } | { error: string };
    type Step = [string, string[], string[], string[], string[], string[], string[], string];
    interface Case {
      dimension: number;
      sites: number[][];
      vertices: { type: VertexType; site: string; phase: [string, string] | null }[];
      edges: [string, string, EdgeType][];
      inputs: string[];
      outputs: string[];
      expected: {
        matrix: Matrix;
        cost: number;
        maxSteps: number;
        simplified:
          | { stop: string; steps: Step[]; vertices: string[]; edges: string[]; cost: number }
          | { error: string };
        tensor: Matrix;
        forgotten: Matrix;
      };
    }
    const path = new URL("./generated/reference.json", import.meta.url);
    const reference = JSON.parse(readFileSync(path, "utf8")) as {
      rules: RewriteRule[];
      cases: Case[];
    };
    const id = (text: string) => BigInt(text) as VertexId;
    const text = (ids: readonly bigint[]) => ids.map(String);

    function build(c: Case): Graph {
      const g = new Graph({ dimension: c.dimension });
      for (const site of c.sites) g.addSite(site);
      g.addVertices(
        c.vertices.map(({ type, site, phase: p }) => ({
          type,
          site: BigInt(site) as SiteId,
          ...(p && { phase: phase(BigInt(p[0]), BigInt(p[1])) }),
        })),
      );
      g.addEdges(c.edges.map(([a, b, type]) => ({ source: id(a), target: id(b), type })));
      g.setBoundaries({ inputs: c.inputs.map(id), outputs: c.outputs.map(id) });
      return g;
    }

    function outcome<T>(action: () => T): T | { error: string } {
      try {
        return action();
      } catch (error) {
        if (error instanceof GeoZxError) return { error: error.code };
        throw error;
      }
    }
    const matrix = (g: Graph) => outcome(() => ({ data: g.evaluate().data.map(flat) }));

    it("knows the same rules", () => {
      expect([...rewrite.ZX_RULES, ...rewrite.GEOMETRIC_RULES]).toEqual(reference.rules);
    });

    it("gives the same results on random diagrams", () => {
      const applied = new Set<string>();
      let evaluated = 0;
      for (const c of reference.cases) {
        const g = build(c);
        const { expected } = c;
        expect(matrix(g)).toEqual(expected.matrix);
        expect(geometry.wireCost(g).value).toBe(expected.cost);
        expect(matrix(g.tensor(g))).toEqual(expected.tensor);
        expect(matrix(geometry.forget(g))).toEqual(expected.forgotten);
        const simplified = outcome(() => {
          const { stop, steps } = rewrite.run(g, reference.rules, { maxSteps: expected.maxSteps });
          const after = g.snapshot();
          return {
            stop,
            steps: steps.map((s) => {
              applied.add(s.rule);
              const { relation } = s.cost;
              return [
                s.rule,
                text(s.involvedVertices),
                text(s.involvedEdges),
                text(s.removedVertices),
                text(s.removedEdges),
                text(s.addedEdges),
                flat(s.scalarAfter),
                relation.type === "triangleInequality"
                  ? `via ${relation.via}`
                  : relation.type === "intervalBound"
                    ? `${relation.beforeLower} to ${relation.afterUpper}`
                    : relation.type,
              ];
            }),
            vertices: text(after.vertices.map((v) => v.id)),
            edges: text(after.edges.map((e) => e.id)),
            cost: geometry.wireCost(g).value,
          };
        });
        expect(simplified).toEqual(expected.simplified);
        if ("data" in expected.matrix) {
          expect(matrix(g)).toEqual(expected.matrix); // rewriting keeps the linear map
          evaluated += 1;
        }
        g.dispose();
      }
      expect(reference.cases).toHaveLength(300);
      expect(evaluated).toBeGreaterThan(200);
      expect([...applied].sort()).toEqual([...reference.rules].sort());
    });
  });
});
