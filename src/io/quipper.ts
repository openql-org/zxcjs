// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { addAngles, decimalAngle, rational, toPhase } from "../circuit/angle.js";
import { Circuit, type GateName } from "../circuit/circuit.js";
import type { Phase } from "../types.js";
import { atLine, failure, gateLimit, MAX_NESTING, type ParseOptions, tooManyGates, workLimit } from "./options.js";

interface Line {
  readonly text: string;
  readonly number: number;
}

interface Block {
  readonly name: string | undefined;
  readonly line: number;
  readonly inputs: readonly number[];
  readonly outputs: readonly number[];
  readonly body: readonly Line[];
}

interface Size {
  readonly gates: number;
  /** Number of lines, where long lines count more. */
  readonly work: number;
  /** Levels of subroutines below this block. */
  readonly depth: number;
}

/** The expansion may read this many lines for each gate allowed by `maxGates`. */
const WORK_PER_GATE = 8;

function parseWires({ text, number }: Line): number[] {
  const list = text.slice(text.indexOf(":") + 1).trim().replace(/,$/, "");
  if (list === "none" || list === "") return [];
  const result = list.split(",").map((item) => {
    const [, wire, type] = /^\s*(\d+)\s*:\s*(\w+)\s*$/.exec(item) ?? [];
    if (wire === undefined) throw failure(number, `unexpected "${item.trim()}"`);
    if (type !== "Qbit") throw failure(number, `a wire of type ${type}`, "Unsupported");
    return integer(wire, number);
  });
  if (new Set(result).size !== result.length) throw failure(number, "a wire is listed twice");
  return result;
}

function integer(text: string, line: number): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 0) throw failure(line, `invalid wire or repetition count: ${text}`);
  return value;
}

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let name: string | undefined;
  let open: { line: number; inputs: number[]; body: Line[] } | undefined;
  let number = 0;
  for (const raw of text.split("\n")) {
    number += 1;
    const line = { text: raw.trim(), number };
    if (line.text === "") continue;
    if (line.text.startsWith("Inputs:")) {
      if (open) throw failure(number, 'missing "Outputs:"');
      open = { line: number, inputs: parseWires(line), body: [] };
    } else if (line.text.startsWith("Outputs:")) {
      if (!open) throw failure(number, 'missing "Inputs:"');
      blocks.push({ name, ...open, outputs: parseWires(line) });
      open = undefined;
      name = undefined;
    } else if (open) open.body.push(line);
    else if (line.text.startsWith("Subroutine:")) {
      name = /"(.*)"/.exec(line.text)?.[1];
      if (name === undefined) throw failure(number, "a subroutine without a name");
    } else if (!/^(Shape|Controllable):/.test(line.text)) {
      throw failure(number, `unexpected "${line.text.slice(0, 40)}"`);
    }
  }
  if (open) throw failure(number, 'missing "Outputs:"');
  if (blocks.length === 0) throw failure(number, 'missing "Inputs:"');
  return blocks;
}

const GATES: Record<string, readonly [plain: GateName, adjoint: GateName, controlled?: GateName]> = {
  not: ["x", "x", "cx"],
  X: ["x", "x", "cx"],
  Y: ["y", "y", "cy"],
  Z: ["z", "z", "cz"],
  H: ["h", "h", "ch"],
  S: ["s", "sdg"],
  T: ["t", "tdg"],
  V: ["sx", "sxdg"],
  swap: ["swap", "swap", "cswap"],
};
const ROTATIONS: Record<string, readonly [plain: GateName, controlled: GateName]> = {
  "exp(-i%X)": ["rx", "crx"],
  "exp(-i%Y)": ["ry", "cry"],
  "exp(-i%Z)": ["rz", "crz"],
};
/** Phase gates, as multiples of π. */
const PHASES: Record<string, Phase> = {
  Z: rational(1n),
  S: rational(1n, 2n),
  T: rational(1n, 4n),
};

const wires = (text: string, line: number) => text.trim() === "" ? [] :
  text.split(",").map((wire) => {
    if (!/^\d+$/.test(wire.trim())) throw failure(line, "an empty or invalid wire");
    return integer(wire.trim(), line);
  });

/** Main circuit with its subroutines, before the qubits are numbered. */
class QuipperParser {
  readonly #blocks: ReadonlyMap<string | undefined, Block>;
  readonly #options: ParseOptions;
  readonly #limit: number;
  readonly #sizes = new Map<Block, Size>();

  constructor(text: string, options: ParseOptions) {
    this.#options = options;
    this.#limit = gateLimit(options);
    const blocks = new Map<string | undefined, Block>();
    for (const block of parseBlocks(text)) {
      if (blocks.has(block.name)) {
        const name = block.name === undefined ? "main circuit" : `subroutine "${block.name}"`;
        throw failure(block.line, `a second ${name}`);
      }
      blocks.set(block.name, block);
    }
    this.#blocks = blocks;
  }

  parse(): Circuit {
    const { subroutine } = this.#options;
    const main = this.#blocks.get(subroutine);
    if (main === undefined) throw failure(1, `no subroutine "${subroutine}"`);
    this.#checkSize(main);
    const indices = new Map<number, number>();
    const index = (wire: number) => {
      if (!indices.has(wire)) indices.set(wire, indices.size);
      return indices.get(wire) as number;
    };
    const inputs = main.inputs.map(index);
    for (const { text } of main.body) {
      const wire = /^QInit[01]\((\d+)\)/.exec(text)?.[1];
      if (wire !== undefined) index(integer(wire, main.line));
    }
    const circuit = new Circuit(indices.size, { inputs });
    const lookup = (line: Line) => (wire: number) => {
      const qubit = indices.get(wire);
      if (qubit === undefined) throw failure(line.number, `no wire ${wire}`);
      return qubit;
    };
    this.#run(circuit, main, lookup);
    const ordered = main.outputs.map((wire) => indices.get(wire));
    const outputs = new Set(ordered);
    if (outputs.size !== circuit.outputs.length || circuit.outputs.some((o) => !outputs.has(o))) {
      throw failure(main.body.at(-1)?.number ?? 1, "the outputs differ from the existing wires");
    }
    // Circuit outputs use ascending qubit order, so place each declared output in that slot.
    const slots = circuit.outputs;
    const current = [...slots];
    const positions = new Map(current.map((wire, i) => [wire, i]));
    let gates = circuit.gates.length;
    for (const [i, wire] of ordered.entries()) {
      const j = positions.get(wire as number) as number;
      if (j === i) continue;
      if (++gates > this.#limit) throw tooManyGates(main.line, this.#limit);
      circuit.add("swap", [slots[i] as number, slots[j] as number]);
      positions.set(current[i] as number, j);
      positions.set(current[j] as number, i);
      [current[i], current[j]] = [current[j] as number, current[i] as number];
    }
    return circuit;
  }

  /** Size after expansion, computed first because subroutines can be repeated millions of times. */
  #size(block: Block, depth = 0): Size {
    const known = this.#sizes.get(block);
    if (known !== undefined) return known;
    if (depth > this.#blocks.size) throw failure(block.line, "a subroutine that contains itself");
    const tooDeep = () => failure(block.line, "subroutines nested too deeply", "CircuitLimit");
    if (depth > MAX_NESTING) throw tooDeep();
    let [gates, work, below] = [0, 1, 0];
    for (const { text, number } of block.body) {
      work += 1 + text.length / 100;
      const [, repeat, name] = /^Subroutine(?:\(x(\d+)\))?\["([^"]*)"/.exec(text) ?? [];
      const inner = name === undefined ? undefined : this.#blocks.get(name);
      if (inner) {
        const size = this.#size(inner, depth + 1);
        // The depth below counts too, as a known size ends the search before it reaches the limit.
        below = Math.max(below, 1 + size.depth);
        if (below > MAX_NESTING) throw tooDeep();
        const count = integer(repeat ?? "1", number);
        // Sizes can be infinite, and 0 · Infinity is NaN, which no limit would stop.
        if (count === 0) continue;
        gates += count * size.gates;
        work += count * size.work;
      } else if (!text.startsWith("Comment")) {
        // A negative control becomes an X gate before and after.
        gates += 1 + Number(/^Q(?:Init|Term)1\(/.test(text)) +
          2 * (text.match(/[[,]\s*-\d+\s*(?=[,\]])/g)?.length ?? 0);
      }
    }
    const size = { gates, work, depth: below };
    this.#sizes.set(block, size);
    return size;
  }

  #checkSize(main: Block): void {
    const { gates, work } = this.#size(main);
    if (gates > this.#limit || work > workLimit(this.#limit, WORK_PER_GATE)) {
      const names = [...this.#blocks.keys()].filter((name) => name !== undefined);
      throw failure(
        1,
        `the expansion to ${gates} gates is more than maxGates allows; to read one subroutine, set subroutine to one of: ${names.join(", ")}`,
        "CircuitLimit",
        "maxGates",
      );
    }
  }

  #run(circuit: Circuit, block: Block, lookup: (line: Line) => (wire: number) => number): void {
    for (const line of block.body) {
      if (line.text.startsWith("Comment")) continue;
      atLine(line.number, () => {
        if (line.text.startsWith("Subroutine")) this.#call(circuit, line, lookup(line));
        else this.#gate(circuit, line, lookup(line));
      });
    }
  }

  #call(circuit: Circuit, { text, number }: Line, lookup: (wire: number) => number): void {
    const pattern =
      /^Subroutine(?:\(x(\d+)\))?\["([^"]*)"(?:, shape "[^"]*")?\](\*?)\s*\(([\d,\s]*)\) -> \(([\d,\s]*)\)(.*)$/;
    const [, repeat = "1", name, adjoint, from, to, rest = ""] = pattern.exec(text) ?? [];
    if (name === undefined || from === undefined || to === undefined) {
      throw failure(number, "malformed subroutine call");
    }
    const inner = this.#blocks.get(name);
    if (inner === undefined) throw failure(number, `no subroutine "${name}"`);
    const [outer, target, inputs] = [wires(from, number), wires(to, number), inner.inputs];
    if (
      adjoint !== "" ||
      !/^(\s*with nocontrol)?\s*$/.test(rest) ||
      outer.join() !== target.join() ||
      inputs.join() !== inner.outputs.join() ||
      inner.body.some((line) => /^Q(Init|Term)/.test(line.text))
    ) {
      throw failure(number, "a subroutine with controls, an adjoint or ancillas", "Unsupported");
    }
    if (outer.length !== inputs.length) throw failure(number, "wrong number of wires");
    if (new Set(outer).size !== outer.length) throw failure(number, "a wire is used twice");
    const map = new Map(inputs.map((wire, i) => [wire, lookup(outer[i] as number)]));
    const count = integer(repeat, number);
    for (let i = 0; i < count; i += 1) {
      this.#run(circuit, inner, (line) => (wire) => {
        const qubit = map.get(wire);
        if (qubit === undefined) throw failure(line.number, `no wire ${wire}`);
        return qubit;
      });
    }
  }

  #gate(circuit: Circuit, { text, number }: Line, lookup: (wire: number) => number): void {
    const [, kind, value, wire] = /^Q(Init|Term)([01])\((\d+)\)(?:\s*with nocontrol)?$/.exec(text) ?? [];
    if (wire !== undefined) {
      const qubits = [lookup(integer(wire, number))];
      if (kind === "Init") circuit.add("init", qubits);
      if (value === "1") circuit.add("x", qubits);
      if (kind === "Term") circuit.add("term", qubits);
      return;
    }
    const pattern =
      /^(QGate|QRot)\["([^"]*)"(?:,\s*([^\]]*))?\](\*?)\(([\d,\s]+)\)(?:\s*with controls=\[([^\]]*)\])?(?:\s*with nocontrol)?$/;
    const [, type, name, angle, star, targetText, controlText] = pattern.exec(text) ?? [];
    if (type === undefined || name === undefined || targetText === undefined) {
      const known = /^(QMeas|QDiscard|CInit|CTerm|CDiscard|CGate|CNot|GPhase|QPrep|QUnprep)/;
      throw failure(number, `"${text.slice(0, 60)}"`, known.test(text) ? "Unsupported" : "ParseError");
    }
    if (type === "QGate" && angle !== undefined) throw failure(number, "QGate takes no rotation parameter");
    const targets = wires(targetText, number).map(lookup);
    const signed = (controlText ?? "").split(",").filter((item) => item.trim() !== "");
    const controls = signed.map((item) => {
      const [, sign, control] = /^\s*([+-])(\d+)\s*$/.exec(item) ?? [];
      if (control === undefined) throw failure(number, `unexpected control "${item}"`);
      return { qubit: lookup(integer(control, number)), negative: sign === "-" };
    });
    const flip = () => {
      for (const { qubit, negative } of controls) if (negative) circuit.add("x", [qubit]);
    };
    const qubits = [...controls.map((control) => control.qubit), ...targets];
    flip();
    if (type === "QRot") {
      const names = Object.hasOwn(ROTATIONS, name) ? ROTATIONS[name] : undefined;
      if (names === undefined || controls.length > 1 || angle === undefined) {
        throw failure(number, `rotation "${name}"`, "Unsupported");
      }
      // exp(-i·t·Z) is rz(2t).
      const t = decimalAngle(angle.trim());
      const phase = toPhase(addAngles(t, t), this.#options.approximateAngles ?? false);
      const signedPhase = star ? rational(-phase.numerator, phase.denominator) : phase;
      circuit.add(names[controls.length] as GateName, qubits, [signedPhase]);
    } else this.#named(circuit, number, name, star === "*", controls.length, qubits);
    flip();
  }

  #named(
    circuit: Circuit,
    line: number,
    name: string,
    adjoint: boolean,
    controls: number,
    qubits: number[],
  ): void {
    const names = Object.hasOwn(GATES, name) ? GATES[name] : undefined;
    const phase = Object.hasOwn(PHASES, name) ? PHASES[name] : undefined;
    if (names && controls === 0) circuit.add(names[adjoint ? 1 : 0], qubits);
    else if (names?.[2] && controls === 1) circuit.add(names[2], qubits);
    else if ((name === "not" || name === "X") && controls > 1) circuit.add("mcx", qubits);
    else if (phase && controls > 0) {
      circuit.add("mcp", qubits, [adjoint ? rational(-phase.numerator, phase.denominator) : phase]);
    } else throw failure(line, `gate "${name}" with ${controls} controls`, "Unsupported");
  }
}

/**
 * Reads a circuit in the ASCII format of Quipper.
 *
 * Qubits are numbered in the order of the inputs and then of their initialization.
 * `QTerm0(w)` states that w is in the state 0, and becomes a projection on it. Subroutines
 * are expanded.
 */
export function parseQuipper(text: string, options: ParseOptions = {}): Circuit {
  return new QuipperParser(text, options).parse();
}
