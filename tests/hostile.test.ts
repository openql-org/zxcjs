// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Damaged and malicious input: every reader ends soon, with a result or a GeoZxError, and never
// drops a part of the file silently.
import { beforeAll, describe, expect, it } from "vitest";
import { Circuit, type Gate, GeoZxError, type GeoZxErrorCode, init, io } from "../src/node.js";

beforeAll(() => init());

/** The code of the error; any other kind of error fails the test. */
function codeOf(action: () => unknown): GeoZxErrorCode | "none" {
  try {
    action();
  } catch (error) {
    if (error instanceof GeoZxError) return error.code;
    throw error;
  }
  return "none";
}

const qasm = (body: string, options?: io.ParseOptions) =>
  io.parseQasm(`OPENQASM 2.0; qreg q[3];\n${body}`, options);
const repeat = (count: number, item: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => item(i)).join("\n");

describe("small files that expand to much work", () => {
  it("limits calls of gates without content", () => {
    const text = `gate g0 a {} ${repeat(40, (i) => `gate g${i + 1} a { g${i} a; g${i} a; }`)} g40 q[0];`;
    expect(codeOf(() => qasm(text))).toBe("CircuitLimit");
  });

  it("limits the evaluation of long angles in repeated gates", () => {
    const sum = `a${"+a".repeat(5000)}`;
    const text = `gate g0(a) x { rz(${sum}) x; }
      ${repeat(19, (i) => `gate g${i + 1}(a) x { g${i}(a) x; g${i}(a) x; }`)} g19(pi) q[0];`;
    expect(codeOf(() => qasm(text))).toBe("CircuitLimit");
  });

  const call = (name: string, times: number) => `Subroutine(x${times})["${name}", shape "Q"] (0) -> (0)`;
  const block = (name: string, body: string) =>
    `Subroutine: "${name}"\nShape: "Q"\nControllable: no\nInputs: 0:Qbit\n${body}\nOutputs: 0:Qbit`;

  it("limits calls of Quipper subroutines without content", () => {
    const main = `Inputs: 0:Qbit\n${call("S0", 1e12)}\nOutputs: 0:Qbit`;
    expect(codeOf(() => io.parseQuipper(`${main}\n${block("S0", "")}`))).toBe("CircuitLimit");
    const chain = repeat(20_000, (i) => block(`S${i}`, i < 19_999 ? call(`S${i + 1}`, 1) : ""));
    const single = main.replace(/x\d+/, "x1");
    expect(codeOf(() => io.parseQuipper(`${single}\n${chain}`))).toBe("CircuitLimit");
    expect(codeOf(() => io.parseQuipper(`${single}\n${block("S0", call("S0", 1))}`))).toBe("ParseError");
  });

  it("limits Quipper subroutines whose size is infinite, also after calling them 0 times", () => {
    const most = Number.MAX_SAFE_INTEGER;
    const blocks = repeat(25, (i) =>
      `${block(`S${i}`, i < 24 ? call(`S${i + 1}`, most) : 'QGate["H"](0)')}\n`);
    const main = (...calls: string[]) =>
      `Inputs: 0:Qbit\n${calls.join("\n")}\nOutputs: 0:Qbit\n${blocks}`;
    expect(codeOf(() => io.parseQuipper(main(call("S0", 1))))).toBe("CircuitLimit");
    expect(codeOf(() => io.parseQuipper(main(call("S0", 0), call("S0", 1))))).toBe("CircuitLimit");
    expect(codeOf(() => io.parseQuipper(main(call("S0", 1), call("S0", 0))))).toBe("CircuitLimit");
    expect(io.parseQuipper(main(call("S0", 0), call("S24", 2))).gates.length).toBe(2);
  });

  it("limits the depth of Quipper subroutines in any order of the calls", () => {
    const parse = (levels: number, first: string[]) => {
      const blocks = Array.from({ length: levels }, (_, i) =>
        block(`S${i}`, i < levels - 1 ? call(`S${i + 1}`, 1) : 'QGate["H"](0)'));
      const calls = [...first, call("S0", 1)].join("\n");
      return codeOf(() =>
        io.parseQuipper(`Inputs: 0:Qbit\n${calls}\nOutputs: 0:Qbit\n${blocks.join("\n")}`));
    };
    // Calls from the innermost to the outermost one, each of which finds a known size.
    const inwards = (levels: number) =>
      Array.from({ length: levels }, (_, i) => call(`S${levels - 1 - i}`, 0));
    for (const levels of [200, 201, 6000]) {
      const expected = levels <= 200 ? "none" : "CircuitLimit";
      expect(parse(levels, []), `${levels}`).toBe(expected);
      expect(parse(levels, inwards(levels)), `${levels}, known sizes`).toBe(expected);
      expect(parse(levels, [call(`S${levels >> 1}`, 0)]), `${levels}, one known`).toBe(expected);
    }
  });

  it("counts gates on whole registers before listing them", () => {
    const register = "OPENQASM 2.0; qreg q[900000]; creg c[900000];";
    expect(codeOf(() => io.parseQasm(`${register} ${repeat(2000, () => "x q;")}`))).toBe("CircuitLimit");
    expect(codeOf(() => io.parseQasm(`${register} ${repeat(2000, () => "barrier q;")}`))).toBe("CircuitLimit");
    const ignore = { ignoreFinalMeasurements: true };
    expect(codeOf(() => io.parseQasm(`${register} ${repeat(2000, () => "measure q -> c;")}`, ignore))).toBe("CircuitLimit");
  });

  it("limits the number of qubits", () => {
    for (const text of ["qreg q[4294967296];", `qreg q[${"9".repeat(400)}];`, "creg c[4294967296];", "qreg a[600000]; qreg b[600000];"]) {
      expect(codeOf(() => io.parseQasm(`OPENQASM 2.0; ${text}`)), text.slice(0, 40)).toBe("CircuitLimit");
    }
    expect(codeOf(() => new Circuit(4294967296))).toBe("CircuitLimit");
  });
});

describe("angles that are too large for exact arithmetic", () => {
  it("are floating-point values", () => {
    for (const text of ["((2^1000)^1000)^1000", "1e-1000", `0.${"1".repeat(5000)}`, `(${"3*".repeat(5000)}3)`]) {
      expect(codeOf(() => qasm(`rz(pi*${text}) q[0];`)), text.slice(0, 40)).toBe("InexactAngle");
    }
    const [gate] = qasm("rz(pi/4 + 1e-300) q[0];", { approximateAngles: true }).gates;
    expect(gate?.angles).toEqual([{ numerator: 1n, denominator: 4n }]);
  });

  it("stay limited when gates multiply them", () => {
    const text = `gate g0(a) x { rz(pi*a) x; }
      ${repeat(60, (i) => `gate g${i + 1}(a) x { g${i}(a*a) x; }`)} g60(3) q[0];`;
    expect(codeOf(() => qasm(text))).toBe("InexactAngle");
  });
});

describe("deep nesting", () => {
  it("is an error, not a stack overflow", () => {
    for (const text of [
      `${"(".repeat(20_000)}pi${")".repeat(20_000)}`,
      `${"-".repeat(20_000)}pi`,
      `${"+".repeat(20_000)}pi`,
      `${"2^".repeat(20_000)}2`,
      `${"sin(".repeat(20_000)}pi${")".repeat(20_000)}`,
    ]) {
      expect(codeOf(() => qasm(`rz(${text}) q[0];`)), text.slice(0, 10)).toBe("ParseError");
    }
    const chain = `gate g0 a { x a; } ${repeat(20_000, (i) => `gate g${i + 1} a { g${i} a; }`)} g20000 q[0];`;
    expect(codeOf(() => qasm(chain))).toBe("CircuitLimit");
  });

  it("does not include long sums and products", () => {
    const [gate] = qasm(`rz(pi${"+pi".repeat(20_000)}) q[0];`).gates;
    expect(gate?.angles).toEqual([{ numerator: 20_001n, denominator: 1n }]);
    expect(qasm(`rz(pi${"*2/2".repeat(20_000)}) q[0];`).gates[0]?.angles).toEqual([
      { numerator: 1n, denominator: 1n },
    ]);
  });
});

describe("maxGates", () => {
  it("must be a number that can be a limit", () => {
    const readers = [
      (o: io.ParseOptions) => qasm("x q;", o),
      (o: io.ParseOptions) => io.parseQc(".v a\nBEGIN\nX a\nEND", o),
      (o: io.ParseOptions) => io.parseQuipper("Inputs: 0:Qbit\nOutputs: 0:Qbit", o),
    ];
    for (const read of readers) {
      for (const maxGates of [Number.NaN, -1, 1.5, "10" as unknown as number, null as unknown as number]) {
        expect(codeOf(() => read({ maxGates })), String(maxGates)).toBe("InvalidArgument");
      }
      expect(codeOf(() => read({ maxGates: Number.POSITIVE_INFINITY }))).toBe("none");
    }
  });

  it("allows exactly that many gates", () => {
    const nested = "gate g a { x a; h a; } g q[0]; x q[1];";
    expect(qasm(nested, { maxGates: 3 }).gates.length).toBe(3);
    expect(codeOf(() => qasm(nested, { maxGates: 2 }))).toBe("CircuitLimit");
    const others = "gate e a {} e q[0]; barrier q; measure q -> c; barrier q;";
    expect(qasm(`creg c[3]; ${others}`, { maxGates: 0, ignoreFinalMeasurements: true }).gates.length).toBe(2);
    const qc = ".v a\nBEGIN\nX a\nH a\nEND";
    expect(io.parseQc(qc, { maxGates: 2 }).gates.length).toBe(2);
    expect(codeOf(() => io.parseQc(qc, { maxGates: 1 }))).toBe("CircuitLimit");
    expect(() => io.parseQc(qc, { maxGates: 1 })).toThrowError(expect.objectContaining({ limit: "maxGates" }) as Error);
    // A negative control adds two X gates.
    const quipper = 'Inputs: 0:Qbit, 1:Qbit\nQGate["not"](0) with controls=[-1]\nOutputs: 0:Qbit, 1:Qbit';
    expect(io.parseQuipper(quipper, { maxGates: 3 }).gates.length).toBe(3);
    expect(codeOf(() => io.parseQuipper(quipper, { maxGates: 2 }))).toBe("CircuitLimit");
  });
});

describe("parts that would be dropped", () => {
  it("rejects content after the end of a .qc file", () => {
    const text = ".v a\nBEGIN\nH a\nEND\n";
    expect(codeOf(() => io.parseQc(`${text}\n# a comment\n`))).toBe("none");
    expect(codeOf(() => io.parseQc(`${text}BEGIN\nX a\nEND\n`))).toBe("Unsupported");
  });

  it("rejects variables of a .qc file that are not declared", () => {
    const text = (header: string) => `${header}\nBEGIN\nH a\nEND`;
    expect(codeOf(() => io.parseQc(text(".v a b\n.i a B")))).toBe("ParseError");
    expect(codeOf(() => io.parseQc(text(".i a B\n.v a b")))).toBe("ParseError");
    expect(codeOf(() => io.parseQc(text(".v a b\n.o c")))).toBe("ParseError");
    // Without .v, the other lists declare the variables.
    expect(io.parseQc(text(".i a b\n.o a c")).qubits).toBe(3);
  });

  it("rejects two Quipper circuits of the same name", () => {
    const block = 'Subroutine: "S"\nShape: "Q"\nControllable: no\nInputs: 0:Qbit\nOutputs: 0:Qbit\n';
    const main = "Inputs: 0:Qbit\nOutputs: 0:Qbit\n";
    expect(codeOf(() => io.parseQuipper(main + block))).toBe("none");
    expect(codeOf(() => io.parseQuipper(main + block + block))).toBe("ParseError");
    expect(codeOf(() => io.parseQuipper(main + main))).toBe("ParseError");
  });
});

describe("damaged diagrams in JSON", () => {
  const vertices = [{ id: 0, t: 0 }, { id: 1, t: 1, phase: "1/4" }, { id: 2, t: 0 }];
  const base = { version: 2, inputs: [0], outputs: [2], vertices, edges: [[0, 1, 1], [1, 2, 1]] };
  const read = (changes: object) => codeOf(() => io.parseGraph(JSON.stringify({ ...base, ...changes })));
  const withVertex = (vertex: object) => read({ vertices: [...vertices, vertex] });

  it("rejects a vertex that is given twice", () => {
    expect(read({})).toBe("none");
    expect(withVertex({ id: 1, t: 2 })).toBe("ParseError");
    expect(withVertex({ id: "1", t: 2 })).toBe("ParseError");
    const older = {
      wire_vertices: { a: { annotation: { coord: [0, 0], input: true } } },
      node_vertices: { a: { data: { type: "Z" } } },
      undir_edges: {},
    };
    expect(codeOf(() => io.parseGraph(JSON.stringify(older)))).toBe("ParseError");
  });

  it("rejects numbers that JSON.parse rounds", () => {
    const file = (first: string, second: string) =>
      codeOf(() => io.parseGraph(`{"version":2,"inputs":[0],"outputs":[2],"vertices":[
        {"id":0,"t":0},{"id":${first},"t":1},{"id":2,"t":0}],"edges":[[0,${second},1],[${second},2,1]]}`));
    expect(file("9007199254740991", "9007199254740991")).toBe("none");
    expect(file('"9007199254740993"', '"9007199254740993"')).toBe("none");
    expect(file('"9007199254740992"', '"9007199254740993"')).toBe("ParseError");
    for (const [first, second] of [
      ["9007199254740992", "9007199254740993"],
      ["9007199254740993", "9007199254740993"],
      ["-9007199254740992", "-9007199254740993"],
      ["1e400", "1e400"],
      ["1.5", "1.5"],
    ] as const) {
      expect(file(first, second), first).toBe("ParseError");
    }
    const phase = (text: string) =>
      codeOf(() => io.parseGraph(JSON.stringify(base).replace('"1/4"', text)));
    expect(phase("1")).toBe("none");
    expect(phase("0.25")).toBe("none");
    expect(phase('"9007199254740993"')).toBe("none");
    expect(phase("9007199254740993")).toBe("ParseError");
    const older = (first: string) => codeOf(() => io.parseGraph(`{"wire_vertices":{
      "a":{"annotation":{"coord":[0,0],"input":${first}}},"b":{"annotation":{"coord":[0,0],"output":0}}},
      "node_vertices":{},"undir_edges":{"e":{"src":"a","tgt":"b"}}}`));
    expect(older("0")).toBe("none");
    expect(older("9007199254740993")).toBe("ParseError");
    expect(older("0.5")).toBe("ParseError");
  });

  it("keeps the nodes of the scalar apart from the vertices", () => {
    const text = JSON.stringify({
      ...base,
      vertices: [...vertices, { id: "scalar 0", t: 2 }],
      scalar: { phasenodes: ["1/2"] },
    });
    const { graph } = io.parseGraph(text);
    expect(graph.snapshot().vertices.map((v) => v.type)).toEqual(["boundary", "Z", "boundary", "X", "Z"]);
  });

  it("reports values of the wrong type", () => {
    const strange = { toString: 1, valueOf: 1 };
    expect(read({ scalar: "{" })).toBe("ParseError");
    expect(read({ scalar: { power2: 1e300 } })).toBe("ParseError");
    expect(withVertex({ id: 9, t: "length" })).toBe("Unsupported");
    expect(withVertex({ id: 9, t: strange })).toBe("Unsupported");
    expect(withVertex({ t: 1 })).toBe("ParseError");
    expect(withVertex({ id: strange, t: 1 })).toBe("ParseError");
    expect(withVertex({ id: 9, t: 1, phase: "1/0" })).toBe("ZeroDenominator");
    expect(withVertex({ id: 9, t: 1, phase: strange })).toBe("Unsupported");
    expect(withVertex({ id: 9, t: 1, phase: `1/${"9".repeat(5000)}` })).not.toBe("none");
    expect(read({ edges: [[0, strange, 1]] })).toBe("ParseError");
    expect(read({ edges: [[0, 1, strange]] })).toBe("Unsupported");
    expect(read({ inputs: [strange] })).toBe("ParseError");
    expect(read({ version: strange })).toBe("Unsupported");
    const older = (coord: unknown, data: object) => codeOf(() => io.parseGraph(JSON.stringify({
      wire_vertices: { a: { annotation: { coord, input: true } } }, node_vertices: { b: { data } }, undir_edges: {},
    })));
    expect(older([0, strange], {})).toBe("ParseError");
    expect(older([0, 0], { type: strange })).toBe("Unsupported");
  });
});

it("ends with a result or a GeoZxError for damaged files", () => {
  const files: [(text: string) => unknown, string][] = [
    [io.parseQasm, "OPENQASM 2.0; qreg q[2]; creg c[2]; gate g(a) x, y { rz(-a/2^2) x; cx x, y; } g(3*pi/4) q[0], q[1]; h q; barrier q;"],
    [io.parseQc, ".v a b c\n.i a b\nBEGIN\nH a\ntof a b c\nT* b\nf3 a b c\nEND\n"],
    [io.parseQuipper, 'Inputs: 0:Qbit, 1:Qbit\nQInit0(2)\nQGate["not"](2) with controls=[+0,-1]\nQRot["exp(-i%Z)",0.0](1)\nSubroutine(x2)["S", shape "Q"] (0) -> (0)\nOutputs: 0:Qbit, 1:Qbit, 2:Qbit\nSubroutine: "S"\nInputs: 0:Qbit\nQGate["H"](0)\nOutputs: 0:Qbit\n'],
    [io.parseGraph, '{"version":2,"inputs":[0],"outputs":[2],"vertices":[{"id":0,"t":0},{"id":1,"t":1,"phase":"3π/4"},{"id":2,"t":0}],"edges":[[0,1,1],[1,2,2]],"scalar":{"power2":-1,"phase":"1/4","phasenodes":["1/2"]}}'],
  ];
  // A fixed sequence of pseudo-random numbers (mulberry32), so that a failure can be repeated.
  let state = 1;
  const below = (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % limit;
  };
  for (const [read, text] of files) {
    expect(codeOf(() => read(text))).toBe("none");
    for (let i = 0; i < 3000; i += 1) {
      let damaged = text;
      for (let edits = 1 + below(3); edits > 0; edits -= 1) {
        const [at, length, from] = [below(damaged.length + 1), below(6), below(damaged.length + 1)];
        const inserted = below(2) === 0 ? "" : damaged.slice(from, from + 1 + below(8));
        damaged = damaged.slice(0, at) + inserted + damaged.slice(at + length);
      }
      try {
        read(damaged);
      } catch (error) {
        if (!(error instanceof GeoZxError) || error.code === "Internal") {
          throw new Error(`unexpected error for ${JSON.stringify(damaged)}`, { cause: error });
        }
      }
    }
  }
});

describe("names that every object has", () => {
  const header = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[1];\n';
  const names = ["__proto__", "constructor", "toString", "hasOwnProperty"];
  const prototypes = [Object, Array, Map, Set, Function].map((type) => type.prototype as object);
  /** Every property of the prototypes, with what it holds. */
  const contents = () =>
    prototypes.flatMap((object) =>
      Reflect.ownKeys(object).flatMap((key) => {
        const { value, get, set } = Object.getOwnPropertyDescriptor(object, key) ?? {};
        return [key, value as unknown, get, set];
      }),
    );
  /** Compares by identity, since the prototypes hold functions and each other. */
  const expectUnchanged = (before: unknown[]) => {
    const after = contents();
    expect(after.length).toBe(before.length);
    expect(after.every((item, i) => Object.is(item, before[i]))).toBe(true);
  };

  it.each(names)("mean nothing else in a file: %s", (name) => {
    const before = contents();
    const gates = (circuit: Circuit) => circuit.gates.map((gate) => gate.name);
    // As names that the file declares
    expect(gates(io.parseQasm(`${header}gate ${name} a { h a; } ${name} q[0];`))).toEqual(["h"]);
    expect(gates(io.parseQc(`.v ${name}\nBEGIN\nH ${name}\nEND\n`))).toEqual(["h"]);
    // As names that it does not declare
    expect(codeOf(() => io.parseQasm(`${header}${name} q[0];`))).toBe("ParseError");
    expect(codeOf(() => io.parseQasm(`${header}rz(${name}) q[0];`))).toBe("ParseError");
    expect(codeOf(() => io.parseQasm(`${header}h ${name}[0];`))).toBe("ParseError");
    expect(codeOf(() => io.parseQc(`.v a\nBEGIN\n${name} a\nEND\n`))).toBe("Unsupported");
    const quipper = (line: string) => `Inputs: 0:Qbit\n${line}\nOutputs: 0:Qbit\n`;
    expect(codeOf(() => io.parseQuipper(quipper(`QGate["${name}"](0)`)))).toBe("Unsupported");
    const call = quipper(`Subroutine(x1)["${name}", shape "Q"] (0) -> (0)`);
    expect(codeOf(() => io.parseQuipper(call))).toBe("ParseError");
    expectUnchanged(before);
  });

  it("do not change objects as keys of a diagram", () => {
    const before = contents();
    const extra = '"__proto__": { "polluted": 1 }, "constructor": { "prototype": { "polluted": 1 } }';
    const text = `{ ${extra}, "version": 2, "inputs": [0], "outputs": [1], "edges": [[0, 1, 1]],
      "vertices": [{ "id": 0, "t": 0, ${extra} }, { "id": 1, "t": 0 }] }`;
    const { graph } = io.parseGraph(text);
    expect(graph.snapshot().vertices.length).toBe(2);
    graph.dispose();
    const older = `{ "wire_vertices": { "__proto__": { "annotation": { "coord": [0, 0], "input": true } },
      "constructor": { "annotation": { "coord": [1, 0], "output": true } } },
      "node_vertices": {},
      "undir_edges": { "toString": { "src": "__proto__", "tgt": "constructor" } } }`;
    const { graph: named } = io.parseGraph(older);
    const { inputs, outputs, edges } = named.snapshot();
    expect([inputs.length, outputs.length, edges.length]).toEqual([1, 1, 1]);
    named.dispose();
    expectUnchanged(before);
  });
});

it("does not let the gates of a circuit be changed from outside", () => {
  const circuit = new Circuit(2).add("rz", [0], [{ numerator: 1n, denominator: 4n }]);
  const gates = circuit.gates as Gate[];
  const [first] = gates as [Gate];
  const bogus = { name: "bogus", qubits: [9], angles: [] } as unknown as Gate;
  expect(() => gates.push(bogus)).toThrow(TypeError);
  expect(() => (first.qubits as number[]).push(9)).toThrow(TypeError);
  expect(() => Object.assign(first.angles[0] as object, { denominator: 0n })).toThrow(TypeError);
  expect(() => (circuit.inputs as number[]).push(9)).toThrow(TypeError);
  circuit.add("x", [1]);
  expect(circuit.gates.map((gate) => gate.name)).toEqual(["rz", "x"]);
  expect(gates.length).toBe(1); // the list as it was
});
