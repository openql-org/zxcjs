// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { type Angle, addAngles, decimalAngle, divideAngles, multiplyAngles, negateAngle, PI, powerAngle, radians, toPhase } from "../circuit/angle.js";
import { Circuit, gateArity, type GateName, MAX_QUBITS } from "../circuit/circuit.js";
import { atLine, failure, gateLimit, MAX_NESTING, type ParseOptions, tooManyGates, workLimit } from "./options.js";

interface Token {
  readonly kind: "name" | "number" | "string" | "symbol" | "end";
  readonly text: string;
  readonly line: number;
}

const TOKEN =
  /(\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|([\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Nd}_]*)|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|("[^"\n]*"|'[^'\n]*')|(->|==|\*\*|[^\s])/uy;

/** Splits OpenQASM into tokens, one at a time, since files can be large. */
class Lexer {
  readonly #text: string;
  #position = 0;
  #line = 1;
  #count = 0;
  #next: Token;

  constructor(text: string) {
    this.#text = text;
    this.#next = this.#read();
  }

  #read(): Token {
    while (this.#position < this.#text.length) {
      TOKEN.lastIndex = this.#position;
      const match = TOKEN.exec(this.#text) as RegExpExecArray;
      this.#position = TOKEN.lastIndex;
      const line = this.#line;
      const [text, space, name, number, string] = match;
      if (space !== undefined) {
        for (const c of space) if (c === "\n") this.#line += 1;
        continue;
      }
      const kind = name ? "name" : number ? "number" : string ? "string" : "symbol";
      return { kind, text, line };
    }
    return { kind: "end", text: "end of file", line: this.#line };
  }

  get peek(): Token {
    return this.#next;
  }

  /** Number of tokens taken so far. */
  get count(): number {
    return this.#count;
  }

  next(): Token {
    const token = this.#next;
    this.#count += 1;
    this.#next = this.#read();
    return token;
  }

  accept(symbol: string): boolean {
    if (this.#next.kind !== "symbol" || this.#next.text !== symbol) return false;
    this.next();
    return true;
  }

  expect(symbol: string): void {
    const token = this.next();
    if (token.kind !== "symbol" || token.text !== symbol) {
      throw failure(token.line, `expected "${symbol}" but found "${token.text}"`);
    }
  }

  take(kind: "name" | "number" | "string"): Token {
    const token = this.next();
    if (token.kind !== kind) {
      throw failure(token.line, `expected a ${kind} but found "${token.text}"`);
    }
    return token;
  }
}

type Environment = ReadonlyMap<string, Angle>;
type Expression = (environment: Environment) => Angle;
/** An expression, and whether its type in OpenQASM 3 is an integer. */
type Typed = readonly [value: Expression, integer: boolean];
type Operator = (a: Angle, b: Angle) => Angle;

const FUNCTIONS: Record<string, (x: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  ln: Math.log,
  sqrt: Math.sqrt,
};

/** An operation on integers whose result in OpenQASM 3 is not the exact number. */
function requireInteger(result: Angle, line: number, what: string): Angle {
  if (typeof result === "number" || result.plain.denominator !== 1n) {
    throw failure(line, `${what}; write one of them with a decimal point`, "Unsupported");
  }
  return result;
}

const TAU = addAngles(PI, PI);
const subtractAngles = (a: Angle, b: Angle) => addAngles(a, negateAngle(b));

function parseExpression(lexer: Lexer, parameters: ReadonlySet<string>, version: number): Expression {
  let depth = 0;
  /** Operands joined by operators of equal precedence, evaluated from left to right. */
  const chain = (
    operand: () => Typed,
    operators: Readonly<Record<string, Operator>>,
  ): Typed => {
    let [first, integer] = operand();
    const rest: { operator: Operator; operand: Expression }[] = [];
    for (;;) {
      const { line } = lexer.peek;
      const symbol = Object.keys(operators).find((s) => lexer.accept(s));
      if (symbol === undefined) break;
      let operator = operators[symbol] as Operator;
      const [next, other] = operand();
      integer &&= other;
      if (symbol === "/" && integer && version === 3) {
        operator = (a, b) =>
          requireInteger(divideAngles(a, b), line, "a division of integers with a remainder");
      }
      rest.push({ operator, operand: next });
    }
    if (rest.length === 0) return [first, integer];
    return [(e) => rest.reduce((value, next) => next.operator(value, next.operand(e)), first(e)), integer];
  };
  const sum = () => chain(product, { "+": addAngles, "-": subtractAngles });
  const product = () => chain(unary, { "*": multiplyAngles, "/": divideAngles });
  /** Every nested part of an expression passes through here. */
  const unary = (): Typed => {
    if (depth >= MAX_NESTING) throw failure(lexer.peek.line, "an angle nested too deeply");
    depth += 1;
    const result = signed();
    depth -= 1;
    return result;
  };
  const signed = (): Typed => {
    if (lexer.accept("-")) {
      const [a, integer] = unary();
      return [(e) => negateAngle(a(e)), integer];
    }
    if (lexer.accept("+")) return unary();
    const [base, integer] = atom();
    const { line, text } = lexer.peek;
    if (text === "^" && version === 3) {
      throw failure(line, '"^", which is not the power in OpenQASM 3; the power is "**"', "Unsupported");
    }
    if (!lexer.accept(version === 3 ? "**" : "^")) return [base, integer];
    const [exponent, other] = unary();
    if (version !== 3 || !integer || !other) {
      return [(e) => powerAngle(base(e), exponent(e)), false];
    }
    const power: Expression = (e) =>
      requireInteger(powerAngle(base(e), exponent(e)), line, "a power of integers that is not one");
    return [power, true];
  };
  const atom = (): Typed => {
    if (lexer.accept("(")) {
      const inner = sum();
      lexer.expect(")");
      return inner;
    }
    const token = lexer.next();
    if (token.kind === "number") {
      const value = decimalAngle(token.text);
      return [() => value, /^\d+$/.test(token.text)];
    }
    if (token.kind === "name") {
      const { text } = token;
      if (parameters.has(text)) return [(e) => e.get(text) as Angle, false];
      if (text === "pi" || text === "π") return [() => PI, false];
      if (version === 3 && (text === "tau" || text === "τ")) return [() => TAU, false];
      const call = Object.hasOwn(FUNCTIONS, text) ? FUNCTIONS[text] : undefined;
      if (call) {
        lexer.expect("(");
        const [argument] = sum();
        lexer.expect(")");
        return [(e) => call(radians(argument(e))), false];
      }
    }
    throw failure(token.line, `unexpected "${token.text}" in an angle`);
  };
  return sum()[0];
}

/** Parses `( a, b, ... )` if present. */
function parseAngles(lexer: Lexer, parameters: ReadonlySet<string>, version: number): Expression[] {
  const angles: Expression[] = [];
  if (!lexer.accept("(") || lexer.accept(")")) return angles;
  do angles.push(parseExpression(lexer, parameters, version));
  while (lexer.accept(","));
  lexer.expect(")");
  return angles;
}

/** Built-in gates whose name differs from ours, or that have a fixed number of qubits here. */
const ALIASES: Record<string, { name: GateName; qubits?: number; pi?: true }> = {
  U: { name: "u3" },
  u: { name: "u3" },
  u1: { name: "p" },
  phase: { name: "p" },
  CX: { name: "cx" },
  cp: { name: "mcp", qubits: 2 },
  cu1: { name: "mcp", qubits: 2 },
  cphase: { name: "mcp", qubits: 2 },
  ccx: { name: "mcx", qubits: 3 },
  c3x: { name: "mcx", qubits: 4 },
  c4x: { name: "mcx", qubits: 5 },
  ccz: { name: "mcp", qubits: 3, pi: true },
};
const BUILT_IN = new Set<string>([
  ..."id x y z h s sdg t tdg sx sxdg p rx ry rz u2 u3".split(" "),
  ..."cx cy cz ch csx swap crx cry crz cu3 cu rxx rzz cswap".split(" "),
]);

interface Call {
  readonly name: string;
  /** The definition at the call site; undefined denotes a built-in gate. */
  readonly definition: Definition | undefined;
  readonly line: number;
  readonly angles: readonly Expression[];
  /** Positions in the qubit list of the surrounding gate. */
  readonly qubits: readonly number[];
}

interface Definition {
  /** Largest number of definitions that use each other, from this one on. */
  readonly depth: number;
  /** Number of gates after expansion. */
  readonly gates: number;
  /** Tokens visited when expanding the body, including nested calls. */
  readonly work: number;
  readonly parameters: readonly string[];
  readonly qubits: number;
  readonly body: readonly Call[];
}

const KEYWORDS = new Set(
  "OPENQASM include qreg creg qubit bit gate opaque barrier measure reset if pi".split(" "),
);
/** Statements that are recognized only to give a clear error. */
const UNSUPPORTED = new Set(
  "opaque reset if for while def defcal box delay extern let ctrl negctrl inv pow gphase input output const int uint float angle bool complex duration stretch switch return end".split(" "),
);

/** The expansion may read this many tokens of definitions for each gate allowed by `maxGates`. */
const TOKENS_PER_GATE = 32;

class QasmParser {
  readonly #lexer: Lexer;
  readonly #options: ParseOptions;
  readonly #registers = new Map<string, { start: number; size: number; quantum: boolean }>();
  readonly #definitions = new Map<string, Definition>();
  /** Gates are kept until the number of qubits is known. */
  readonly #pending: (() => void)[] = [];
  readonly #measured = new Set<number>();
  /** Largest number of gates, and of tokens in the expanded definitions. */
  readonly #limit: number;
  readonly #tokenLimit: number;
  #tokens = 0;
  #gates = 0;
  /** Qubits in statements that become no gate. */
  #listed = 0;
  #qubits = 0;
  #circuit = new Circuit(0);
  #version = 2;

  constructor(text: string, options: ParseOptions) {
    this.#lexer = new Lexer(text);
    this.#options = options;
    this.#limit = gateLimit(options);
    this.#tokenLimit = workLimit(this.#limit, TOKENS_PER_GATE);
  }

  /** Counts qubits of statements that become no gate, since their lists take memory. */
  #list(count: number, line: number): void {
    this.#listed += count;
    if (this.#listed > this.#limit + MAX_QUBITS) {
      throw failure(line, "too many qubits in statements without gates", "CircuitLimit", "maxGates");
    }
  }

  parse(): Circuit {
    const lexer = this.#lexer;
    const { text, line } = lexer.next();
    if (text !== "OPENQASM") throw failure(line, 'the file does not start with "OPENQASM"');
    const version = lexer.take("number").text;
    this.#version = Number.parseInt(version, 10);
    if (this.#version !== 2 && this.#version !== 3) {
      throw failure(line, `OpenQASM ${version}`, "Unsupported");
    }
    lexer.expect(";");
    while (lexer.peek.kind !== "end") this.#statement();
    this.#circuit = new Circuit(this.#qubits);
    for (const run of this.#pending) run();
    return this.#circuit;
  }

  #statement(): void {
    const lexer = this.#lexer;
    const token = lexer.take("name");
    const { text, line } = token;
    switch (text) {
      case "include": {
        const file = lexer.take("string").text.slice(1, -1);
        if (file !== "qelib1.inc" && file !== "stdgates.inc") {
          throw failure(line, `include of "${file}"`, "Unsupported");
        }
        lexer.expect(";");
        return;
      }
      case "qreg":
      case "creg": {
        const name = this.#newName();
        lexer.expect("[");
        const size = this.#integer();
        lexer.expect("]");
        this.#register(name, size, text === "qreg", line);
        return;
      }
      case "qubit":
      case "bit": {
        let size = 1;
        if (lexer.accept("[")) {
          size = this.#integer();
          lexer.expect("]");
        }
        this.#register(this.#newName(), size, text === "qubit", line);
        return;
      }
      case "gate":
        this.#define();
        return;
      case "barrier": {
        const qubits = lexer.peek.text === ";" ? [] : this.#operands().flat();
        lexer.expect(";");
        this.#list(qubits.length, line);
        this.#pending.push(() => this.#circuit.add("barrier", [...new Set(qubits)]));
        return;
      }
      case "measure": {
        const qubits = this.#operand(true);
        this.#list(qubits.length, line);
        if (lexer.accept("->")) {
          if (this.#operand(false).length !== qubits.length) {
            throw failure(line, "the registers of a measurement differ in size");
          }
        }
        lexer.expect(";");
        this.#measure(qubits, line);
        return;
      }
      default:
        if (this.#registers.get(text)?.quantum === false) {
          this.#assignment(token);
          return;
        }
        if (UNSUPPORTED.has(text) && !this.#definitions.has(text)) {
          throw failure(line, `"${text}"`, "Unsupported");
        }
        this.#application(text, line);
    }
  }

  /** The rest of `c = measure q;` or `c[0] = measure q[0];`, the forms of OpenQASM 3. */
  #assignment({ text, line }: Token): void {
    const lexer = this.#lexer;
    const bits = this.#element(text, line, false);
    if (this.#version !== 3 || !lexer.accept("=") || lexer.peek.text !== "measure") {
      throw failure(line, "assignment to a classical register", "Unsupported");
    }
    lexer.next();
    const qubits = this.#operand(true);
    this.#list(qubits.length, line);
    if (qubits.length !== bits.length) {
      throw failure(line, "the registers of a measurement differ in size");
    }
    lexer.expect(";");
    this.#measure(qubits, line);
  }

  #measure(qubits: readonly number[], line: number): void {
    if (!this.#options.ignoreFinalMeasurements) {
      throw failure(
        line,
        "measurement; set ignoreFinalMeasurements to leave out final ones",
        "Unsupported",
      );
    }
    for (const qubit of qubits) this.#measured.add(qubit);
  }

  #integer(): number {
    const { text, line } = this.#lexer.take("number");
    if (!/^\d+$/.test(text)) throw failure(line, `expected an integer but found "${text}"`);
    return Number(text);
  }

  #newName(): string {
    const { text, line } = this.#lexer.take("name");
    const valid = this.#version === 3 || /^[a-z][A-Za-z0-9_]*$/.test(text);
    if (!valid || KEYWORDS.has(text)) throw failure(line, `"${text}" is not a valid name`);
    return text;
  }

  #register(name: string, size: number, quantum: boolean, line: number): void {
    this.#lexer.expect(";");
    if (size === 0) throw failure(line, "a register must not be empty");
    if (size + (quantum ? this.#qubits : 0) > MAX_QUBITS) {
      throw failure(line, `more than ${MAX_QUBITS} ${quantum ? "qubits" : "bits"}`, "CircuitLimit");
    }
    if (this.#registers.has(name)) throw failure(line, `"${name}" is declared twice`);
    this.#registers.set(name, { start: quantum ? this.#qubits : 0, size, quantum });
    if (quantum) this.#qubits += size;
  }

  /** A register or one of its elements, as a list of indices. */
  #operand(quantum: boolean): number[] & { whole?: boolean } {
    const { text, line } = this.#lexer.take("name");
    return this.#element(text, line, quantum);
  }

  /** The register of this name, or one element if an index follows. */
  #element(text: string, line: number, quantum: boolean): number[] & { whole?: boolean } {
    const lexer = this.#lexer;
    const register = this.#registers.get(text);
    if (register?.quantum !== quantum) {
      throw failure(line, `no ${quantum ? "quantum" : "classical"} register "${text}"`);
    }
    if (!lexer.accept("[")) {
      const all = Array.from({ length: register.size }, (_, i) => register.start + i);
      return Object.assign(all, { whole: true });
    }
    const index = this.#integer();
    lexer.expect("]");
    if (index >= register.size) throw failure(line, `${text}[${index}] is out of range`);
    return [register.start + index];
  }

  #operands() {
    const operands = [];
    do operands.push(this.#operand(true));
    while (this.#lexer.accept(","));
    return operands;
  }

  #define(): void {
    const lexer = this.#lexer;
    const { line } = lexer.peek;
    const name = this.#version === 3 ? lexer.take("name").text : this.#gateName();
    const names = (end: string): string[] => {
      const list: string[] = [];
      while (lexer.peek.text !== end) {
        list.push(lexer.take("name").text);
        if (!lexer.accept(",")) break;
      }
      if (new Set(list).size !== list.length) throw failure(line, "a name is used twice");
      return list;
    };
    let parameters: string[] = [];
    if (lexer.accept("(")) {
      parameters = names(")");
      lexer.expect(")");
    }
    const qubits = names("{");
    const known = new Set(parameters);
    const body: Call[] = [];
    let [depth, gates, work] = [1, 0, 0];
    lexer.expect("{");
    while (!lexer.accept("}")) {
      const start = lexer.count;
      const call = lexer.take("name");
      const angles = parseAngles(lexer, known, this.#version);
      const positions: number[] = [];
      do {
        const qubit = lexer.take("name");
        const position = qubits.indexOf(qubit.text);
        if (position < 0) throw failure(qubit.line, `no qubit "${qubit.text}" in gate ${name}`);
        positions.push(position);
      } while (lexer.accept(","));
      lexer.expect(";");
      if (call.text === name) throw failure(call.line, `gate ${name} calls itself`);
      if (call.text === "barrier") {
        if (angles.length !== 0) throw failure(call.line, "barrier takes no angles");
        continue;
      }
      this.#checkGate(call.text, call.line);
      const inner = this.#definitions.get(call.text);
      this.#checkArity(call.text, call.line, angles.length, positions, inner);
      depth = Math.max(depth, 1 + (inner?.depth ?? 0));
      gates += inner?.gates ?? 1;
      const tokens = lexer.count - start;
      work += tokens + (inner?.work ?? 0);
      body.push({ name: call.text, definition: inner, line: call.line, angles, qubits: positions });
    }
    if (this.#definitions.has(name)) throw failure(line, `gate ${name} is defined twice`);
    if (depth > MAX_NESTING) throw failure(line, "gates nested too deeply", "CircuitLimit");
    this.#definitions.set(name, { depth, gates, work, parameters, qubits: qubits.length, body });
  }

  #gateName(): string {
    const { text, line } = this.#lexer.take("name");
    if (KEYWORDS.has(text)) throw failure(line, `"${text}" is not a valid name`);
    return text;
  }

  #checkGate(name: string, line: number): void {
    if (!this.#definitions.has(name) && !Object.hasOwn(ALIASES, name) && !BUILT_IN.has(name)) {
      throw failure(line, `unknown gate "${name}"`);
    }
  }

  #checkArity(
    name: string, line: number, angles: number, qubits: readonly number[],
    definition: Definition | undefined,
  ): void {
    const alias = Object.hasOwn(ALIASES, name) ? ALIASES[name] : undefined;
    const shape = definition === undefined
      ? gateArity(alias?.name ?? name as GateName)
      : { angles: definition.parameters.length, min: definition.qubits, max: definition.qubits };
    const count = alias?.pi && definition === undefined ? angles + 1 : angles;
    if (count !== shape.angles || qubits.length < shape.min || qubits.length > shape.max ||
        (definition === undefined && alias?.qubits !== undefined && qubits.length !== alias.qubits)) {
      throw failure(line, `wrong number of qubits or angles for ${name}`);
    }
    if (new Set(qubits).size !== qubits.length) throw failure(line, "a qubit is used twice");
  }

  #application(name: string, line: number): void {
    const lexer = this.#lexer;
    this.#checkGate(name, line);
    const definition = this.#definitions.get(name);
    const environment = new Map<string, Angle>();
    const angles = parseAngles(lexer, new Set(), this.#version).map((angle) => atLine(line, () => angle(environment)));
    const operands = this.#operands();
    lexer.expect(";");
    const sizes = new Set(operands.filter((o) => o.whole).map((o) => o.length));
    if (sizes.size > 1) throw failure(line, "the registers differ in size");
    const [count = 1] = sizes;
    const gates = definition?.gates ?? 1;
    if (gates === 0) this.#list(count, line);
    this.#gates += gates * count;
    if (this.#gates > this.#limit) throw tooManyGates(line, this.#limit);
    this.#tokens += (definition?.work ?? 0) * count;
    if (this.#tokens > this.#tokenLimit) {
      throw failure(line, `too much work to expand ${name}; raise maxGates to allow it`, "CircuitLimit", "maxGates");
    }
    for (const qubit of operands.flat()) {
      if (this.#measured.has(qubit)) throw failure(line, "a gate after a measurement", "Unsupported");
    }
    this.#pending.push(() => {
      for (let i = 0; i < count; i += 1) {
        this.#apply(name, definition, line, angles, operands.map((o) => o[o.whole ? i : 0] as number));
      }
    });
  }

  /** Expands a gate. A gate can only use those defined before it, so this ends. */
  #apply(
    name: string, definition: Definition | undefined, line: number,
    angles: readonly Angle[], qubits: readonly number[],
  ): void {
    this.#checkArity(name, line, angles.length, qubits, definition);
    if (definition === undefined) {
      const alias = Object.hasOwn(ALIASES, name) ? ALIASES[name] : undefined;
      atLine(line, () => {
        const phases = (alias?.pi ? [...angles, PI] : angles).map((angle) =>
          toPhase(angle, this.#options.approximateAngles ?? false),
        );
        this.#circuit.add(alias?.name ?? (name as GateName), qubits, phases);
      });
      return;
    }
    const { parameters, body } = definition;
    const environment = new Map(parameters.map((p, i) => [p, angles[i] as Angle]));
    for (const call of body) {
      this.#apply(
        call.name,
        call.definition,
        call.line,
        call.angles.map((angle) => atLine(call.line, () => angle(environment))),
        call.qubits.map((position) => qubits[position] as number),
      );
    }
  }
}

/**
 * Reads an OpenQASM 2 program, or an OpenQASM 3 program that uses only registers and gates.
 *
 * Qubits are numbered in the order of declaration. Gates defined in the file are expanded, and
 * the gates of `qelib1.inc` and `stdgates.inc` are known with or without the include.
 */
export function parseQasm(text: string, options: ParseOptions = {}): Circuit {
  return new QasmParser(text, options).parse();
}
