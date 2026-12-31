// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Simplifies the diagram of a circuit and draws it. index.html maps the package name to dist.
import { GeoZxError, init, io, optimize, simplify } from "@zxcjs/zxcjs";

const element = (id) => {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`no element ${id}`);
  return found;
};
const COLORS = { Z: "#cfe8cf", X: "#f2c4c4", H: "#ffe58a", boundary: "#fff", identity: "#ddd" };

const phaseText = ({ numerator, denominator }) => {
  if (numerator === 0n) return "";
  return denominator === 1n ? "π" : `${numerator === 1n ? "" : numerator}π/${denominator}`;
};

/** Columns by the distance from the inputs, or from any vertex when there are none. */
function positions({ vertices, edges, inputs, outputs }) {
  const column = new Map(inputs.map((id) => [id, 0]));
  let last = 0;
  for (const { id } of vertices) {
    const queue = column.size === 0 || (id === vertices.at(-1)?.id && !column.has(id)) ? [id] : [...column.keys()];
    for (const start of queue) if (!column.has(start)) column.set(start, 0);
    for (const v of queue) {
      for (const { source, target } of edges) {
        const next = source === v ? target : target === v ? source : undefined;
        if (next === undefined || column.has(next)) continue;
        column.set(next, (column.get(v) ?? 0) + 1);
        queue.push(next);
      }
    }
  }
  for (const c of column.values()) last = Math.max(last, c);
  for (const id of outputs) column.set(id, last);
  const rows = new Map();
  return new Map(
    vertices.map(({ id }) => {
      const c = column.get(id) ?? 0;
      const row = rows.get(c) ?? 0;
      rows.set(c, row + 1);
      return [id, { x: 40 + c * 90, y: 40 + row * 60 + (c % 2) * 20 }];
    }),
  );
}

function draw(snapshot) {
  const svg = element("diagram");
  const at = positions(snapshot);
  const create = (name, attributes, text = "") => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    node.textContent = text;
    return node;
  };
  const lines = snapshot.edges.map(({ source, target, type }) => {
    const [a, b] = [at.get(source), at.get(target)];
    return create("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: type });
  });
  const nodes = snapshot.vertices.flatMap(({ id, type, phase }) => {
    const { x, y } = at.get(id);
    const label = phase === undefined ? "" : phaseText(phase);
    return [
      create("circle", { cx: x, cy: y, r: type === "boundary" ? 5 : 15, fill: COLORS[type] }),
      create("text", { x, y: y + 4 }, label),
    ];
  });
  const points = [...at.values()];
  const size = (axis) => Math.max(80, ...points.map((p) => p[axis])) + 40;
  svg.setAttribute("viewBox", `0 0 ${size("x")} ${size("y")}`);
  svg.replaceChildren(...lines, ...nodes);
}

function run() {
  const result = element("result");
  try {
    const circuit = io.parseCircuit(/** @type {HTMLTextAreaElement} */ (element("source")).value);
    const { graph } = circuit.toGraph();
    // Without the comparison, which only small diagrams allow, large circuits work too.
    const options = /** @type {const} */ ({ verification: "notRequested" });
    const reduced = simplify.reduce(graph, options);
    draw(reduced.graph.snapshot());
    const extracted = optimize.extract(reduced.graph, options);
    const small = optimize.local(extracted.circuit);
    /** @param {string} name @param {import("@zxcjs/zxcjs").optimize.BasicReport} report */
    const line = (name, { cost, tCount }) =>
      `${name}: ${cost.gates} gates, ${cost.cnots} CNOTs, T count ${tCount ?? "not defined"}`;
    result.textContent = [
      line("before", optimize.basicGates(circuit)),
      line("after", optimize.basicGates(small.circuit)),
      "",
      io.writeQasm(small.circuit),
    ].join("\n");
    graph.dispose();
    reduced.graph.dispose();
  } catch (error) {
    if (!(error instanceof GeoZxError)) throw error;
    result.textContent = error.message; // for example a line that cannot be read
  }
}

await init();
const button = /** @type {HTMLButtonElement} */ (element("run"));
button.addEventListener("click", run);
button.disabled = false;
run();
