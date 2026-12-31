// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { rational } from "../circuit/angle.js";
import type { Circuit, Gate, GateName } from "../circuit/circuit.js";
import { GeoZxError } from "../errors.js";
import type { Graph } from "../graph.js";
import { checkOptions } from "../options.js";
import type { EdgeType, ExactScalar, Factor, Phase, VertexId } from "../types.js";

export interface QuipperWriteOptions {
  /**
   * Writes the angles of rotations as rounded decimal numbers, since the format has no exact
   * ones. By default such a gate is an error.
   */
  readonly approximateAngles?: boolean;
}

const unsupported = (detail: string) => new GeoZxError("Unsupported", detail);
const cannot = ({ name, qubits }: Gate, format: string) =>
  unsupported(`${name} on ${qubits.length} qubits in ${format}; optimize.basicGates may help`);

/** A multiple of π such as `3*pi/4`. */
function multiple({ numerator, denominator }: Phase, pi: string, times: string): string {
  if (numerator === 0n) return "0";
  const sign = numerator < 0n ? "-" : "";
  const size = numerator < 0n ? -numerator : numerator;
  const top = size === 1n ? pi : `${size}${times}${pi}`;
  return `${sign}${top}${denominator === 1n ? "" : `/${denominator}`}`;
}

const isPi = ({ numerator, denominator }: Phase) => denominator === 1n && numerator % 2n !== 0n;

/** Names in `qelib1.inc` for a number of qubits. */
const QASM_X = ["", "x", "cx", "ccx", "c3x", "c4x"];
const QASM_PHASE = ["", "p", "cp"];

function qasmGate(gate: Gate): string {
  const { name, qubits, angles } = gate;
  const list = (items: readonly number[]) => items.map((q) => `q[${q}]`).join(", ");
  if (name === "barrier" && qubits.length === 0) return "barrier q;";
  if (name === "mcx") {
    const known = QASM_X[qubits.length];
    if (known === undefined) throw cannot(gate, "OpenQASM");
    return `${known} ${list(qubits)};`;
  }
  if (name === "mcp") {
    const known = QASM_PHASE[qubits.length];
    const angle = angles[0] as Phase;
    if (known !== undefined) return `${known}(${multiple(angle, "pi", "*")}) ${list(qubits)};`;
    const flip = QASM_X[qubits.length];
    if (flip === undefined || !isPi(angle)) throw cannot(gate, "OpenQASM");
    // A controlled Z is a controlled X between two H gates.
    const h = `h ${list(qubits.slice(-1))};`;
    return `${h}\n${flip} ${list(qubits)};\n${h}`;
  }
  const values = angles.map((angle) => multiple(angle, "pi", "*")).join(", ");
  return `${name}${values && `(${values})`} ${list(qubits)};`;
}

function rejectAncillas(circuit: Circuit, format: string): void {
  if (circuit.inputs.length !== circuit.qubits || circuit.outputs.length !== circuit.qubits) {
    throw unsupported(`qubits that start or end within the circuit in ${format}`);
  }
}

/**
 * Writes a circuit in OpenQASM 2, with the gates of the extended `qelib1.inc`. Angles are
 * exact multiples of `pi`. Circuits with `init` or `term`, `mcx` with more than four controls, and
 * `mcp` on more than two qubits, except with the angle π, give `Unsupported`.
 */
export function writeQasm(circuit: Circuit): string {
  rejectAncillas(circuit, "OpenQASM");
  const register = circuit.qubits > 0 ? [`qreg q[${circuit.qubits}];`] : [];
  const head = ["OPENQASM 2.0;", 'include "qelib1.inc";', ...register];
  return `${[...head, ...circuit.gates.map(qasmGate)].join("\n")}\n`;
}

/**
 * The number of quarters of π in a phase, from 0 to 7, or undefined if it is not a multiple.
 */
function quarters(angle: Phase): number | undefined {
  const { numerator, denominator } = rational(angle.numerator * 4n, angle.denominator);
  return denominator === 1n ? Number(((numerator % 8n) + 8n) % 8n) : undefined;
}

/** Named gates whose product is the phase of each number of quarters of π. */
const PHASE_GATES = [[], ["T"], ["S"], ["S", "T"], ["Z"], ["Z", "T"], ["S*"], ["T*"]] as const;

const QC: Partial<Record<GateName, string>> = {
  h: "H", x: "X", y: "Y", z: "Z", s: "S", sdg: "S*", t: "T", tdg: "T*",
  cx: "tof", mcx: "tof", cz: "Z", swap: "swap", cswap: "f3",
};

/** The gates of the `.qc` format that one gate becomes. */
function qcNames(name: GateName, qubits: number, angle: Phase | undefined): readonly string[] | undefined {
  if (name === "sx") return ["H", "S", "H"];
  if (name === "sxdg") return ["H", "S*", "H"];
  if (angle !== undefined && (name === "p" || name === "mcp")) {
    if (qubits > 1) return isPi(angle) ? ["Z"] : undefined;
    const count = quarters(angle);
    return count === undefined ? undefined : PHASE_GATES[count];
  }
  const known = QC[name];
  return known === undefined ? undefined : [known];
}

/**
 * Writes a circuit in the `.qc` format, with the variables `q0`, `q1` and so on. Gates with angles
 * give `Unsupported`, except phases that are multiples of π/4 on a qubit, and `mcp` with the
 * angle π. `sx` and `sxdg` become three gates.
 */
export function writeQc(circuit: Circuit): string {
  rejectAncillas(circuit, ".qc");
  const lines = circuit.gates.flatMap((gate) => {
    const { name, qubits, angles } = gate;
    if (name === "id" || name === "barrier") return [];
    const known = qcNames(name, qubits.length, angles[0]);
    if (known === undefined) throw cannot(gate, "the .qc format");
    return known.map((g) => `${g} ${qubits.map((q) => `q${q}`).join(" ")}`);
  });
  const variables = Array.from({ length: circuit.qubits }, (_, i) => ` q${i}`).join("");
  return `.v${variables}\n.i${variables}\n.o${variables}\n\nBEGIN\n${lines.map((l) => `${l}\n`).join("")}END\n`;
}

/** Name, whether it is the adjoint, and number of targets at the end of the qubits. */
const QUIPPER: Partial<Record<GateName, readonly [string, string, number]>> = {
  x: ["not", "", 1], y: ["Y", "", 1], z: ["Z", "", 1], h: ["H", "", 1],
  s: ["S", "", 1], sdg: ["S", "*", 1], t: ["T", "", 1], tdg: ["T", "*", 1],
  sx: ["V", "", 1], sxdg: ["V", "*", 1],
  cx: ["not", "", 1], cy: ["Y", "", 1], cz: ["Z", "", 1], ch: ["H", "", 1], mcx: ["not", "", 1],
  swap: ["swap", "", 2], cswap: ["swap", "", 2],
};
const QUIPPER_ROTATIONS: Partial<Record<GateName, string>> = {
  rx: "X", ry: "Y", rz: "Z", crx: "X", cry: "Y", crz: "Z",
};

/** The angle of a rotation as a number, in multiples of π. Rotations have the period 4π. */
function rounded({ numerator, denominator }: Phase): number {
  // Large integers become infinite as a `number`, so both lose the same number of low bits.
  const shift = BigInt(Math.max(0, 4 * denominator.toString(16).length - 1000));
  return Number((numerator % (4n * denominator)) >> shift) / Number(denominator >> shift);
}

function quipperGate(gate: Gate, approximate: boolean): string[] {
  const { name, qubits, angles } = gate;
  if (name === "id" || name === "barrier") return [];
  if (name === "init") return [`QInit0(${qubits[0]}) with nocontrol`];
  if (name === "term") return [`QTerm0(${qubits[0]}) with nocontrol`];
  const write = (head: string, targets: number) => {
    const controls = qubits.slice(0, -targets).map((q) => `+${q}`);
    const control = controls.length > 0 ? ` with controls=[${controls.join(",")}]` : "";
    return [`${head}(${qubits.slice(-targets).join(",")})${control}`];
  };
  const known = QUIPPER[name];
  if (known !== undefined) return write(`QGate["${known[0]}"]${known[1]}`, known[2]);
  const angle = angles[0];
  if (angle === undefined) throw cannot(gate, "the Quipper format");
  if (name === "p" || name === "mcp") {
    const count = quarters(angle);
    if (count === undefined) throw cannot(gate, "the Quipper format");
    return (PHASE_GATES[count] as readonly string[]).flatMap((g) => write(`QGate["${g[0]}"]${g.slice(1)}`, 1));
  }
  const axis = QUIPPER_ROTATIONS[name];
  if (axis === undefined) throw cannot(gate, "the Quipper format");
  if (!approximate) {
    throw new GeoZxError("InexactAngle", `the angle of ${name}; set approximateAngles to round it`);
  }
  // rz(θ) is exp(-i·(θ/2)·Z).
  const half = rounded(angle) * (Math.PI / 2);
  return write(`QRot["exp(-i%${axis})",${half}]`, 1);
}

/**
 * Writes a circuit in the ASCII format of Quipper. Phases that are not multiples of π/4 give
 * `Unsupported`, and rotations need `approximateAngles`.
 */
export function writeQuipper(circuit: Circuit, options: QuipperWriteOptions = {}): string {
  checkOptions(options, ["approximateAngles"]);
  const wires = (qubits: readonly number[]) =>
    qubits.length > 0 ? qubits.map((q) => `${q}:Qbit`).join(", ") : "none";
  const gates = circuit.gates.flatMap((g) => quipperGate(g, options.approximateAngles ?? false));
  return `${[`Inputs: ${wires(circuit.inputs)}`, ...gates, `Outputs: ${wires(circuit.outputs)}`].join("\n")}\n`;
}

/** The number as `√2^power · exp(iπ · eighths/4)`, if it has this form. */
function splitScalar({ coefficients, exponent }: ExactScalar): [bigint, bigint] | undefined {
  // Multiplying by √2 = ω - ω³ turns a sum of two powers of ω into a single one.
  const single = ([a, b, c, d]: ExactScalar["coefficients"]): [bigint, bigint] | undefined => {
    const [term, ...others] = [a, b, c, d].map((x, i) => [x, i] as const).filter(([x]) => x !== 0n);
    if (term === undefined || others.length > 0) return undefined;
    const size = term[0] < 0n ? -term[0] : term[0];
    if ((size & (size - 1n)) !== 0n) return undefined;
    return [2n * BigInt(size.toString(2).length - 1), BigInt(term[1]) + (term[0] < 0n ? 4n : 0n)];
  };
  const [a, b, c, d] = coefficients;
  const plain = single(coefficients);
  const scaled = plain ?? single([b - d, a + c, b + d, c - a]);
  if (scaled === undefined) return undefined;
  return [scaled[0] - (plain ? 0n : 1n) - 2n * BigInt(exponent), scaled[1]];
}

const ONE: Factor = { sqrt2Power: 0n, phase: { numerator: 0n, denominator: 1n } };

/**
 * Writes a diagram in the JSON format of `.zxg` files (version 2). `factor` is a number that multiplies
 * the diagram, such as the one that `Circuit.toGraph` returns.
 *
 * H vertices become `hadamard` edges. Positions are written as rows and qubits if every vertex
 * has a layout, and are otherwise 0. Diagrams with transports, parallel edges or self-loops, and
 * scalars that are not a power of √2 times a phase, give `Unsupported`; `simplify.reduce` removes
 * parallel edges and self-loops.
 */
export function writeGraph(graph: Graph, factor: Factor = ONE): string {
  graph.validate();
  const { vertices, edges, inputs, outputs, scalar, factor: own } = graph.snapshot();
  const known = splitScalar(scalar);
  if (known === undefined) throw unsupported("a scalar that is not a power of √2 times a phase");
  const names = new Map(vertices.map(({ id }, i) => [id, i]));
  const name = (id: VertexId) => names.get(id) as number;
  const flipped = new Set<VertexId>();
  const boxes = new Set(vertices.filter(({ type }) => type === "H").map(({ id }) => id));
  const pairs = new Set<string>();
  const write = (source: VertexId, target: VertexId, type: EdgeType) => {
    if (type === "transport") throw unsupported("a transport in a JSON diagram");
    const pair = [name(source), name(target)].sort((a, b) => a - b);
    if (source === target || pairs.has(pair.join())) {
      throw unsupported("parallel edges or a self-loop in a JSON diagram");
    }
    pairs.add(pair.join());
    let hadamard = type === "hadamard";
    // An H vertex is a phaseless spider with a Hadamard on one of its two edges.
    for (const end of [source, target]) {
      if (boxes.has(end) && !flipped.has(end)) {
        flipped.add(end);
        hadamard = !hadamard;
      }
    }
    return [...pair, hadamard ? 2 : 1];
  };
  const total = [own.phase, factor.phase].reduce(
    (sum, p) =>
      rational(
        sum.numerator * p.denominator + p.numerator * sum.denominator,
        sum.denominator * p.denominator,
      ),
    rational(known[1], 4n),
  );
  const power = known[0] + own.sqrt2Power + factor.sqrt2Power;
  if (!Number.isSafeInteger(Number(power))) throw unsupported("a power of √2 of this size");
  const placed = vertices.every(({ layout }) => layout !== undefined);
  return JSON.stringify({
    version: 2,
    backend: "simple",
    variable_types: {},
    scalar: { power2: Number(power), phase: multiple(total, "π", "") },
    inputs: inputs.map(name),
    outputs: outputs.map(name),
    edata: {},
    vertices: vertices.map(({ id, type, phase, layout }) => ({
      id: name(id),
      t: type === "boundary" ? 0 : type === "X" ? 2 : 1,
      pos: placed && layout ? [layout.x, layout.y] : [0, 0],
      ...(phase && phase.numerator !== 0n && { phase: multiple(phase, "π", "") }),
    })),
    edges: edges.map(({ source, target, type }) => write(source, target, type)),
  });
}
