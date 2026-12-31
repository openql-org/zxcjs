// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { decimalAngle, multiplyAngles, PI, rational, toPhase } from "../circuit/angle.js";
import type { CircuitGraph } from "../circuit/circuit.js";
import { GeoZxError } from "../errors.js";
import { Graph, type VertexOptions } from "../graph.js";
import type { EdgeType, Phase, VertexId } from "../types.js";

function malformed(detail: string): GeoZxError {
  return new GeoZxError("ParseError", detail);
}

type Json = Record<string, unknown>;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw malformed((error as Error).message);
  }
}

function object(value: unknown, name: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw malformed(`${name} is not an object`);
  }
  return value as Json;
}

function array(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw malformed(`${name} is not a list`);
  return value;
}

/** A value from the file for an error message. */
const show = (value: unknown) => (JSON.stringify(value) ?? "nothing").slice(0, 60);

/** Whether a number is an integer that `JSON.parse` cannot have rounded. */
const isExact = (value: unknown): value is number => Number.isSafeInteger(value);

/** The name of a vertex, which is an integer or a string. */
function nameOf(value: unknown): string {
  if (!isExact(value) && typeof value !== "string") {
    throw malformed(`${show(value)} is not the name of a vertex`);
  }
  return String(value);
}

/** Reads a multiple of π such as `3π/4`, `-pi`, `\pi/2` or `1/4`. */
function parsePhase(value: unknown): Phase {
  if (typeof value === "number" && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    throw malformed(`the phase ${show(value)} is too large for a JSON number`);
  }
  const readable = typeof value === "string" || typeof value === "number";
  const text = readable ? String(value).toLowerCase().replace(/[\s*]/g, "") : "";
  const [, sign, factor, , divisor] = /^(-?)(\d*\.?\d*)(\\?pi|π)?(?:\/(\d+))?$/.exec(text) ?? [];
  if (sign === undefined || !/\d|pi|π/.test(text)) {
    throw new GeoZxError("Unsupported", `the phase ${show(value)}`);
  }
  const scaled = multiplyAngles(PI, decimalAngle(sign + (factor || "1")));
  const phase = toPhase(scaled, false);
  return rational(phase.numerator, phase.denominator * BigInt(divisor ?? "1"));
}

interface Parts {
  readonly vertices: Map<string, VertexOptions>;
  /** Spiders without legs that stand for factors of the scalar. */
  readonly scalars: VertexOptions[];
  readonly edges: { source: string; target: string; type: EdgeType }[];
  readonly inputs: string[];
  readonly outputs: string[];
  sqrt2Power: bigint;
  phase: Phase;
}

function addVertex(parts: Parts, name: string, options: VertexOptions): void {
  if (parts.vertices.has(name)) throw malformed(`vertex ${name} is given twice`);
  parts.vertices.set(name, options);
}

function build(parts: Parts): CircuitGraph {
  const graph = new Graph();
  try {
    const ids = graph.addVertices([...parts.vertices.values(), ...parts.scalars]);
    const byName = new Map([...parts.vertices.keys()].map((name, i) => [name, ids[i] as VertexId]));
    const id = (name: string) => {
      const found = byName.get(name);
      if (found === undefined) throw malformed(`no vertex ${name}`);
      return found;
    };
    graph.addEdges(
      parts.edges.map((e) => ({ source: id(e.source), target: id(e.target), type: e.type })),
    );
    graph.setBoundaries({ inputs: parts.inputs.map(id), outputs: parts.outputs.map(id) });
    graph.validate();
  } catch (error) {
    graph.dispose();
    throw error;
  }
  return { graph, factor: { sqrt2Power: parts.sqrt2Power, phase: parts.phase } };
}

const empty = (): Parts => ({
  vertices: new Map(),
  scalars: [],
  edges: [],
  inputs: [],
  outputs: [],
  sqrt2Power: 0n,
  phase: rational(0n),
});

const VERTEX_TYPES = ["boundary", "Z", "X"] as const;

function parseVersion2(data: Json): CircuitGraph {
  const parts = empty();
  for (const item of array(data.vertices, "vertices")) {
    const vertex = object(item, "a vertex");
    const name = nameOf(vertex.id);
    const type = typeof vertex.t === "number" ? VERTEX_TYPES[vertex.t] : undefined;
    if (type === undefined || vertex.is_ground === true) {
      throw new GeoZxError("Unsupported", `vertex ${name}: only boundaries and Z and X spiders can be read`);
    }
    const phase = vertex.phase === undefined ? undefined : parsePhase(vertex.phase);
    addVertex(parts, name, phase ? { type, phase } : { type });
  }
  for (const item of array(data.edges, "edges")) {
    const [source, target, type] = array(item, "an edge");
    if (type !== 1 && type !== 2) {
      throw new GeoZxError("Unsupported", `an edge of type ${show(type)}`);
    }
    parts.edges.push({
      source: nameOf(source),
      target: nameOf(target),
      type: type === 1 ? "plain" : "hadamard",
    });
  }
  parts.inputs.push(...array(data.inputs ?? [], "inputs").map(nameOf));
  parts.outputs.push(...array(data.outputs ?? [], "outputs").map(nameOf));
  readScalar(parts, data.scalar);
  return build(parts);
}

/** Reads the scalar of a file, which is a record or its JSON text. */
function readScalar(parts: Parts, scalar: unknown): void {
  if (scalar !== undefined) {
    const raw = typeof scalar === "string" ? parseJson(scalar) : scalar;
    const { power2 = 0, phase = "0", phasenodes = [], ...others } = object(raw, "scalar");
    const extra = Object.entries(others).filter(([, value]) => value !== false);
    if (extra.length > 0) {
      throw new GeoZxError("Unsupported", `a scalar with ${extra.map(([key]) => key).join(", ")}`);
    }
    if (!isExact(power2)) throw malformed("power2 is not an integer");
    parts.sqrt2Power = BigInt(power2);
    parts.phase = parsePhase(phase);
    // A phase node is the factor 1 + exp(iπ·phase), a Z spider without legs.
    for (const node of array(phasenodes, "phasenodes")) {
      parts.scalars.push({ type: "Z", phase: parsePhase(node) });
    }
  }
}

/** The older format, with named vertices. */
function parseOlder(data: Json): CircuitGraph {
  const parts = empty();
  const boundaries: { name: string; input: unknown; output: unknown; row: number }[] = [];
  for (const [name, value] of Object.entries(object(data.wire_vertices, "wire_vertices"))) {
    const annotation = object(object(value, name).annotation, `the annotation of ${name}`);
    const [, y] = array(annotation.coord, `the position of ${name}`);
    if (typeof y !== "number") throw malformed(`the position of ${name} is not a number`);
    boundaries.push({ name, input: annotation.input, output: annotation.output, row: -y });
    addVertex(parts, name, { type: "boundary" });
  }
  // Inputs and outputs are given by their number, or else are ordered from top to bottom.
  for (const { name, input, output } of boundaries) {
    for (const number of [input, output]) {
      if (typeof number === "number" && !isExact(number)) {
        throw malformed(`the number of the input or output ${name} is not an exact integer`);
      }
    }
  }
  const ordered = (key: "input" | "output") =>
    boundaries
      .filter((b) => b[key] === true || typeof b[key] === "number")
      .sort((a, b) =>
        typeof a[key] === "number" && typeof b[key] === "number" ? a[key] - b[key] : a.row - b.row,
      )
      .map((b) => b.name);
  parts.inputs.push(...ordered("input"));
  parts.outputs.push(...ordered("output"));
  for (const [name, value] of Object.entries(object(data.node_vertices, "node_vertices"))) {
    const node = object(object(value, name).data ?? {}, `the data of ${name}`);
    const type = node.type ?? "Z";
    if (type === "hadamard") addVertex(parts, name, { type: "H" });
    else if (type === "Z" || type === "X") {
      const phase = node.value === undefined || node.value === "" ? undefined : parsePhase(node.value);
      addVertex(parts, name, phase ? { type, phase } : { type });
    } else throw new GeoZxError("Unsupported", `vertex ${name} of type ${show(type)}`);
  }
  for (const [name, value] of Object.entries(object(data.undir_edges, "undir_edges"))) {
    const { src, tgt } = object(value, name);
    parts.edges.push({ source: nameOf(src), target: nameOf(tgt), type: "plain" });
  }
  if (Object.keys(object(data.dir_edges ?? {}, "dir_edges")).length > 0) {
    throw new GeoZxError("Unsupported", "directed edges");
  }
  readScalar(parts, data.scalar);
  return build(parts);
}

/**
 * Reads a diagram in the JSON format of `.zxg` files (version 2), or in the older format of
 * `.qgraph` files.
 *
 * Positions are not read. `factor` holds the scalar stored in the file. Files in the older format
 * often have none, and their diagrams are then known only up to a scalar.
 */
export function parseGraph(text: string): CircuitGraph {
  const data = object(parseJson(text), "the file");
  if (data.version === 2) return parseVersion2(data);
  if (data.version === undefined && data.wire_vertices !== undefined) return parseOlder(data);
  throw new GeoZxError("Unsupported", `format version ${show(data.version)}`);
}
