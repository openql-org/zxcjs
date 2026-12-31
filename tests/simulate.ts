// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Expected values for circuits and diagrams, computed here from the definitions of the gates and
// of the generators, without calling the library.
import type { Circuit, Factor, Gate, GraphSnapshot, Phase } from "../src/node.js";

/** Complex vector as [real, imaginary] pairs in one array. */
export type Vector = Float64Array;
type Complex = readonly [number, number];
type Matrix = readonly (readonly Complex[])[];

const times = ([a, b]: Complex, [c, d]: Complex): Complex => [a * c - b * d, a * d + b * c];
const cis = (radians: number): Complex => [Math.cos(radians), Math.sin(radians)];
export const radians = (p: Phase) => (Number(p.numerator) / Number(p.denominator)) * Math.PI;

const real = (rows: number[][]): Matrix => rows.map((row) => row.map((x): Complex => [x, 0]));
const diagonal = (...entries: Complex[]): Matrix =>
  entries.map((x, i) => entries.map((_, j): Complex => (i === j ? x : [0, 0])));
const scaled = (factor: Complex, m: Matrix): Matrix => m.map((row) => row.map((x) => times(factor, x)));
/** Identity unless the first qubit is 1. */
const controlled = (m: Matrix): Matrix => {
  const n = m.length;
  const row = (i: number) => (j: number): Complex =>
    i < n || j < n ? [i === j ? 1 : 0, 0] : (m[i - n]?.[j - n] as Complex);
  return Array.from({ length: 2 * n }, (_, i) => Array.from({ length: 2 * n }, (_, j) => row(i)(j)));
};

const R = Math.SQRT1_2;
const X = real([[0, 1], [1, 0]]);
const Y: Matrix = [[[0, 0], [0, -1]], [[0, 1], [0, 0]]];
const Z = real([[1, 0], [0, -1]]);
const H = real([[R, R], [R, -R]]);
const SWAP = real([[1, 0, 0, 0], [0, 0, 1, 0], [0, 1, 0, 0], [0, 0, 0, 1]]);
const SX: Matrix = [[[0.5, 0.5], [0.5, -0.5]], [[0.5, -0.5], [0.5, 0.5]]];
const SXDG: Matrix = [[[0.5, -0.5], [0.5, 0.5]], [[0.5, 0.5], [0.5, -0.5]]];
const p = (a: number) => diagonal([1, 0], cis(a));
const u3 = (theta: number, phi: number, lambda: number): Matrix => {
  const [c, s] = [Math.cos(theta / 2), Math.sin(theta / 2)];
  return [
    [[c, 0], times(cis(lambda), [-s, 0])],
    [times(cis(phi), [s, 0]), times(cis(phi + lambda), [c, 0])],
  ];
};
const rx = (a: number) => u3(a, -Math.PI / 2, Math.PI / 2);
const ry = (a: number) => u3(a, 0, 0);
const rz = (a: number) => diagonal(cis(-a / 2), cis(a / 2));

function gateMatrix({ name, qubits, angles }: Gate): Matrix {
  const [a, b, c, d] = angles.map(radians) as [number, number, number, number];
  const controls = (m: Matrix) => qubits.slice(1).reduce(controlled, m);
  switch (name) {
    case "id": return diagonal([1, 0], [1, 0]);
    case "x": return X;
    case "y": return Y;
    case "z": return Z;
    case "h": return H;
    case "s": return p(Math.PI / 2);
    case "sdg": return p(-Math.PI / 2);
    case "t": return p(Math.PI / 4);
    case "tdg": return p(-Math.PI / 4);
    case "sx": return SX;
    case "sxdg": return SXDG;
    case "p": return p(a);
    case "rx": return rx(a);
    case "ry": return ry(a);
    case "rz": return rz(a);
    case "u2": return u3(Math.PI / 2, a, b);
    case "u3": return u3(a, b, c);
    case "cx": return controlled(X);
    case "cy": return controlled(Y);
    case "cz": return controlled(Z);
    case "ch": return controlled(H);
    case "csx": return controlled(SX);
    case "crx": return controlled(rx(a));
    case "cry": return controlled(ry(a));
    case "crz": return controlled(rz(a));
    case "cu3": return controlled(u3(a, b, c));
    case "cu": return controlled(scaled(cis(d), u3(a, b, c)));
    case "swap": return SWAP;
    case "cswap": return controlled(SWAP);
    case "rzz": return diagonal(cis(-a / 2), cis(a / 2), cis(a / 2), cis(-a / 2));
    case "rxx": {
      const [cos, sin]: Complex[] = [[Math.cos(a / 2), 0], [0, -Math.sin(a / 2)]];
      return [0, 1, 2, 3].map((i) =>
        [0, 1, 2, 3].map((j): Complex => (i === j ? cos : i + j === 3 ? sin : [0, 0]) as Complex),
      );
    }
    case "mcx": return controls(X);
    case "mcp": return controls(p(a));
    // The state 0 and the projection on it, on a space that always has all qubits.
    case "init":
    case "term": return real([[1, 0], [0, 0]]);
    default: throw new Error(`no matrix for ${name}`);
  }
}

/**
 * Applies the circuit to a state of all its qubits; qubit 0 is the most significant bit. A qubit
 * that does not exist is in the state 0.
 */
export function run(circuit: Circuit, input: Vector): Vector {
  const state = Float64Array.from(input);
  for (const gate of circuit.gates) {
    if (gate.name === "barrier") continue;
    const matrix = gateMatrix(gate);
    const bits = gate.qubits.map((qubit) => 1 << (circuit.qubits - 1 - qubit));
    const mask = bits.reduce((x, y) => x | y, 0);
    const offsets = matrix.map((_, i) =>
      bits.reduce((sum, bit, k) => sum + ((i >> (bits.length - 1 - k)) & 1 ? bit : 0), 0),
    );
    // Rows that differ from the identity; most gates have many controls.
    const rows = matrix.flatMap((row, i) =>
      row.every(([re, im], j) => re === (i === j ? 1 : 0) && im === 0)
        ? []
        : [{ i, entries: row.flatMap(([re, im], j) => (re || im ? [{ j, re, im }] : [])) }],
    );
    const old = new Float64Array(2 * offsets.length);
    for (let base = 0; base < 1 << circuit.qubits; base += 1) {
      if (base & mask) continue;
      offsets.forEach((offset, i) => {
        old[2 * i] = state[2 * (base + offset)] as number;
        old[2 * i + 1] = state[2 * (base + offset) + 1] as number;
      });
      for (const { i, entries } of rows) {
        let [re, im] = [0, 0];
        for (const e of entries) {
          const [x, y] = [old[2 * e.j] as number, old[2 * e.j + 1] as number];
          re += e.re * x - e.im * y;
          im += e.re * y + e.im * x;
        }
        const at = 2 * (base + (offsets[i] as number));
        state[at] = re;
        state[at + 1] = im;
      }
    }
  }
  return state;
}

/** Spreads the bits of `value` over the given qubits. */
export function place(value: number, qubits: readonly number[], total: number): number {
  return qubits.reduce(
    (sum, qubit, i) =>
      (value >> (qubits.length - 1 - i)) & 1 ? sum + 2 ** (total - 1 - qubit) : sum,
    0,
  );
}

/** One column of the matrix of a circuit: rows are its outputs, `column` its inputs. */
export function circuitColumn(circuit: Circuit, column: number): Vector {
  const inputs = [...circuit.inputs].sort((a, b) => a - b);
  const state = new Float64Array(2 ** (circuit.qubits + 1));
  state[2 * place(column, inputs, circuit.qubits)] = 1;
  return outputsOf(circuit, run(circuit, state));
}

/** The part of a state of all qubits in which those that no longer exist are 0. */
export function outputsOf(circuit: Circuit, result: Vector): Vector {
  const { outputs } = circuit;
  const values = new Float64Array(2 ** (outputs.length + 1));
  for (let i = 0; i < 2 ** outputs.length; i += 1) {
    const at = 2 * place(i, outputs, circuit.qubits);
    values[2 * i] = result[at] as number;
    values[2 * i + 1] = result[at + 1] as number;
  }
  return values;
}

/**
 * One column of the linear map of a diagram with its scalar, times `factor`.
 *
 * Every spider is a sum over one bit, with the weight exp(iα) for 1: a Z spider copies the bit to
 * its legs, and an X spider does so after a Hadamard matrix on each leg. An H vertex is a Hadamard
 * matrix between one bit on each leg. The bits are summed one after another, as soon as all edges
 * of their vertex are used. A vertex waits for its first neighbor, which keeps the table small and
 * does not change the sum.
 */
export function graphColumn(graph: GraphSnapshot, column: number, factor?: Factor): Vector {
  interface Bit {
    weight: Complex;
    turned: boolean;
    edges: number;
    fixed?: number;
    keep: boolean;
  }
  const bits: Bit[] = [];
  const factors: { a: number; b: number; hadamards: number }[] = [];
  const legs = new Map<bigint, number[]>();
  const neighbor = new Map<bigint, bigint>();
  for (const { source, target } of graph.edges) {
    for (const [a, b] of [[source, target], [target, source]] as const) {
      const first = neighbor.get(a);
      if (first === undefined || b < first) neighbor.set(a, b);
    }
  }
  const turn = (id: bigint) => {
    const first = neighbor.get(id) ?? id;
    return !graph.inputs.some((input) => input === id) && first > id ? first : id;
  };
  const turns = new Map<bigint, bigint>(graph.vertices.map((v) => [v.id, turn(v.id)]));
  const compare = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
  const vertices = [...graph.vertices].sort((a, b) =>
    compare(turns.get(a.id) as bigint, turns.get(b.id) as bigint) || compare(a.id, b.id),
  );
  for (const v of vertices) {
    const input = graph.inputs.indexOf(v.id);
    const make = (): number => {
      const bit: Bit = {
        weight: v.phase ? cis(radians(v.phase)) : [1, 0],
        turned: v.type === "X",
        edges: 0,
        keep: graph.outputs.includes(v.id),
      };
      if (input >= 0) bit.fixed = (column >> (graph.inputs.length - 1 - input)) & 1;
      return bits.push(bit) - 1;
    };
    if (v.type === "H") {
      const pair = [make(), make()];
      legs.set(v.id, pair);
      factors.push({ a: pair[0] as number, b: pair[1] as number, hadamards: 1 });
    } else legs.set(v.id, [make()]);
  }
  const leg = (id: bigint): number => {
    const list = legs.get(id) as number[];
    return (list.length > 1 ? list.shift() : list[0]) as number;
  };
  for (const e of graph.edges) {
    const [a, b] = [leg(e.source), leg(e.target)];
    const hadamards =
      Number(bits[a]?.turned) + Number(bits[b]?.turned) + Number(e.type === "hadamard");
    factors.push({ a, b, hadamards: hadamards === 3 ? 1 : hadamards === 2 ? 0 : hadamards });
  }
  const byLast = new Map<number, typeof factors>();
  for (const f of factors) {
    const last = Math.max(f.a, f.b);
    byLast.set(last, [...(byLast.get(last) ?? []), f]);
    (bits[f.a] as Bit).edges += 1;
    (bits[f.b] as Bit).edges += 1;
  }

  let open: number[] = [];
  let table = Float64Array.of(1, 0);
  bits.forEach((bit, index) => {
    // The new bit becomes the least significant one of the table.
    const next = new Float64Array(2 * table.length);
    const used = byLast.get(index) ?? [];
    open.push(index);
    const position = new Map(open.map((b, i) => [b, open.length - 1 - i]));
    const checks = used.map((f) => ({
      a: position.get(f.a) as number,
      b: position.get(f.b) as number,
      hadamard: f.hadamards === 1,
    }));
    for (let i = 0; i < next.length / 2; i += 1) {
      const value = i & 1;
      if (bit.fixed !== undefined && bit.fixed !== value) continue;
      let scale = 1;
      for (const { a, b, hadamard } of checks) {
        const [x, y] = [(i >> a) & 1, (i >> b) & 1];
        if (hadamard) scale *= x & y ? -R : R;
        else if (x !== y) scale = 0;
      }
      if (scale === 0) continue;
      const old: Complex = [table[2 * (i >> 1)] as number, table[2 * (i >> 1) + 1] as number];
      const [re, im] = value ? times(old, bit.weight) : old;
      next[2 * i] = scale * re;
      next[2 * i + 1] = scale * im;
    }
    table = next;
    for (const f of used) {
      (bits[f.a] as Bit).edges -= 1;
      (bits[f.b] as Bit).edges -= 1;
    }
    for (const done of open.filter((b) => bits[b]?.edges === 0 && !bits[b]?.keep)) {
      const at = open.length - 1 - open.indexOf(done);
      const sum = new Float64Array(table.length / 2);
      for (let i = 0; i < table.length / 2; i += 1) {
        const target = ((i >> (at + 1)) << at) | (i & ((1 << at) - 1));
        sum[2 * target] = (sum[2 * target] as number) + (table[2 * i] as number);
        sum[2 * target + 1] = (sum[2 * target + 1] as number) + (table[2 * i + 1] as number);
      }
      table = sum;
      open = open.filter((b) => b !== done);
    }
  });

  const order = graph.outputs.map((id) => open.length - 1 - open.indexOf(leg(id)));
  const size = 2 ** (Number((factor?.sqrt2Power ?? 0n) + graph.factor.sqrt2Power) / 2);
  // The scalar of the diagram is (a + bω + ci + dω³) / 2^exponent with ω = exp(iπ/4).
  const { coefficients, exponent } = graph.scalar;
  const [a, b, c, d] = coefficients.map((x) => Number(x) / 2 ** exponent) as [number, number, number, number];
  const scalar: Complex = [a + R * (b - d), c + R * (b + d)];
  const total = times(
    times(scalar, cis(radians(graph.factor.phase))),
    factor ? cis(radians(factor.phase)) : [1, 0],
  );
  const result = new Float64Array(table.length);
  for (let i = 0; i < table.length / 2; i += 1) {
    const from = order.reduce((s, bit, k) => s | (((i >> (order.length - 1 - k)) & 1) << bit), 0);
    const value: Complex = [table[2 * from] as number, table[2 * from + 1] as number];
    const [re, im] = times(value, total);
    result[2 * i] = re * size;
    result[2 * i + 1] = im * size;
  }
  return result;
}

/** Largest difference between two vectors. */
export function distance(a: Vector, b: Vector): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  return a.reduce((max, x, i) => Math.max(max, Math.abs(x - (b[i] as number))), 0);
}

/** Largest difference between two vectors after removing a global phase. */
export function distanceUpToPhase(a: Vector, b: Vector): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let [re, im] = [0, 0]; // the inner product of a and b
  for (let i = 0; i < a.length; i += 2) {
    const [x, y, u, v] = [a[i], a[i + 1], b[i], b[i + 1]] as [number, number, number, number];
    re += x * u + y * v;
    im += x * v - y * u;
  }
  const norm = Math.hypot(re, im) || 1;
  const turned = a.map((_, i) => {
    const [x, y] = [a[i & ~1], a[i | 1]] as [number, number];
    return i & 1 ? (x * im + y * re) / norm : (x * re - y * im) / norm;
  });
  return distance(turned, b);
}
