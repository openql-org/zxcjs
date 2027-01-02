// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// The situations covered here follow the tests of PyZX (tests/test_qasm.py and others, Apache-2.0,
// commit ded8379b438fb1f8431154cd4f49276bfef2d709). The tests themselves are written for zxcjs.
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Circuit,
  GeoZxError,
  type GeoZxErrorCode,
  init,
  io,
  type Phase,
} from "../src/node.js";
import { circuitColumn, distance, distanceUpToPhase, graphColumn } from "./simulate.js";

beforeAll(() => init());

const phase = (numerator: number, denominator = 1): Phase => ({
  numerator: BigInt(numerator),
  denominator: BigInt(denominator),
});

function errorOf(action: () => unknown): GeoZxError {
  try {
    action();
  } catch (error) {
    if (error instanceof GeoZxError) return error;
    throw error;
  }
  throw new Error("expected an error");
}
const codeOf = (action: () => unknown): GeoZxErrorCode => errorOf(action).code;

const HEADER = 'OPENQASM 2.0;\ninclude "qelib1.inc";\n';
const qasm = (body: string, options?: io.ParseOptions) =>
  io.parseQasm(`${HEADER}qreg q[3];\n${body}`, options);
/** Gates as `name qubits angles`. */
const list = (circuit: Circuit) =>
  circuit.gates.map(({ name, qubits, angles }) =>
    [name, qubits.join(), ...angles.map((a) => `${a.numerator}/${a.denominator}`)].join(" "),
  );
const angle = (text: string, options?: io.ParseOptions) =>
  qasm(`rz(${text}) q[0];`, options).gates[0]?.angles[0];

/** Largest difference of the matrices, as vectors of all their entries. */
function difference(a: Circuit, b: Circuit, measure = distance): number {
  expect(a.inputs.length).toBe(b.inputs.length);
  const columns = Array.from({ length: 2 ** a.inputs.length }, (_, i) => i);
  const [x, y] = [a, b].map((c) => Float64Array.from(columns.flatMap((i) => [...circuitColumn(c, i)])));
  return measure(x as Float64Array, y as Float64Array);
}

describe("OpenQASM", () => {
  it("numbers the qubits of several registers in order", () => {
    const text = `${HEADER}qreg a[2]; creg c[2]; qreg b[1]; x b[0]; cx a[1], b[0];`;
    const circuit = io.parseQasm(text);
    expect(circuit.qubits).toBe(3);
    expect(list(circuit)).toEqual(["x 2", "cx 1,2"]);
  });

  it("reads exact angles", () => {
    expect(angle("pi/2")).toEqual(phase(1, 2));
    expect(angle("-3*pi/4")).toEqual(phase(-3, 4));
    expect(angle("0.25*pi")).toEqual(phase(1, 4));
    expect(angle("5e-1*pi")).toEqual(phase(1, 2));
    expect(angle("-(pi + pi/2)/(1 + 2)")).toEqual(phase(-1, 2));
    expect(angle("pi/2^3")).toEqual(phase(1, 8));
    expect(angle("2*pi/pi*pi")).toEqual(phase(2));
    expect(angle("0")).toEqual(phase(0));
    expect(angle("1 - 1")).toEqual(phase(0));
    expect(angle("π/3")).toEqual(phase(1, 3));
  });

  it("rounds other angles only on request", () => {
    for (const text of ["0.3", "1 + pi", "pi*pi", "sin(1)", "pi^2"]) {
      expect(codeOf(() => angle(text))).toBe("InexactAngle");
    }
    const { numerator, denominator } = angle("0.3", { approximateAngles: true }) as Phase;
    const value = (Number(numerator) / Number(denominator)) * Math.PI;
    expect(Math.abs(value - 0.3)).toBeLessThan(Math.PI / 2 ** 48);
    expect(codeOf(() => angle("1/0", { approximateAngles: true }))).toBe("ZeroDenominator");
    expect(codeOf(() => angle("ln(0)", { approximateAngles: true }))).toBe("InexactAngle");
  });

  it("applies a gate to whole registers", () => {
    const text = `${HEADER}qreg a[2]; qreg b[2]; h a; cx a, b; cx a[0], b;`;
    expect(list(io.parseQasm(text))).toEqual(["h 0", "h 1", "cx 0,2", "cx 1,3", "cx 0,2", "cx 0,3"]);
    const uneven = `${HEADER}qreg a[2]; qreg b[3]; cx a, b;`;
    expect(codeOf(() => io.parseQasm(uneven))).toBe("ParseError");
    expect(codeOf(() => qasm("cx q[0], q;"))).toBe("ParseError"); // q[0] twice
  });

  it("expands defined gates", () => {
    const circuit = qasm(`
      gate kick(a, b) c, t { rz(a/2) t; cx c, t; rz(-a/(2*b)) t; barrier c, t; }
      gate twice(a) x, y { kick(a, 2) y, x; kick(2*a, 1) x, y; }
      twice(pi/2) q[2], q[0];`);
    expect(list(circuit)).toEqual([
      "rz 2 1/4", "cx 0,2", "rz 2 -1/8",
      "rz 0 1/2", "cx 2,0", "rz 0 -1/2",
    ]);
    // A name that starts with a keyword, and one that replaces a known gate.
    expect(list(qasm("gate gate1 a { x a; } gate1 q[1];"))).toEqual(["x 1"]);
    expect(list(qasm("gate rzz(t) a, b { cx a, b; } rzz(pi) q[0], q[1];"))).toEqual(["cx 0,1"]);
  });

  it("rejects wrong uses of defined gates", () => {
    const define = "gate g(a) x, y { rz(a) x; } ";
    for (const body of [
      `${define} g q[0], q[1];`,
      `${define} g(pi, pi) q[0], q[1];`,
      `${define} g(pi) q[0];`,
      `${define} g(pi) q[1], q[1];`,
      "gate g x { g x; }",
      "gate g x { x y; }",
      "gate g(a) x { rz(b) x; }",
      `${define} ${define}`,
    ]) {
      expect(codeOf(() => qasm(body)), body).toBe("ParseError");
    }
  });

  it("binds calls to the definitions available when they are read", () => {
    expect(list(qasm("x q[0]; gate x a { z a; } x q[0];"))).toEqual(["x 0", "z 0"]);
    expect(list(qasm("gate g a { h a; } gate h a { z a; } g q[0]; h q[0];")))
      .toEqual(["h 0", "z 0"]);
    // Binding the built-in H prevents a cycle through its later replacement.
    expect(list(qasm("gate g a { h a; } gate h a { g a; } h q[0];")))
      .toEqual(["h 0"]);
  });

  it("rejects self calls and malformed calls even in unused definitions", () => {
    for (const body of [
      "gate x a { x a; }", "gate h a { h a; }", "gate g a { g a; }",
      "gate g a { cx a; }", "gate g a { rz a; }", "gate g a { x(pi) a; }",
      "gate g a { x a, a; }", "gate g a { barrier(pi) a; }",
      "gate inner(a) x { rz(a) x; } gate outer x { inner x; }",
      "gate g a { x a; } gate g a { z a; }",
    ]) {
      expect(codeOf(() => qasm(body)), body).toBe("ParseError");
    }
  });

  it("counts expansion using bound definitions", () => {
    const body = "gate g a { h a; } gate h a { x a; z a; } g q[0];";
    expect(list(qasm(body, { maxGates: 1 }))).toEqual(["h 0"]);
  });

  it("distinguishes controlled phases from controlled rotations", () => {
    const cp = qasm("cp(pi/2) q[0], q[1];");
    const crz = qasm("crz(pi/2) q[0], q[1];");
    expect(difference(cp, crz, distanceUpToPhase)).toBeGreaterThan(0.1);
    // They differ by a phase on the control.
    expect(difference(cp, qasm("crz(pi/2) q[0], q[1]; p(pi/4) q[0];"))).toBeLessThan(1e-9);
    expect(difference(crz, qasm("rz(pi/4) q[1]; rzz(-pi/4) q[0], q[1];"))).toBeLessThan(1e-9);
  });

  it("knows the usual equations between gates", () => {
    const same = (a: string, b: string, measure = distance) =>
      expect(difference(qasm(a), qasm(b), measure), `${a} = ${b}`).toBeLessThan(1e-9);
    same("swap q[0], q[1];", "cx q[0], q[1]; cx q[1], q[0]; cx q[0], q[1];");
    same("cx q[0], q[1];", "h q[1]; cz q[1], q[0]; h q[1];");
    same("u2(0, pi) q[0];", "h q[0];");
    same("u3(pi, 0, pi) q[0];", "x q[0];");
    same("u(pi/2, -pi/2, pi/2) q[0];", "rx(pi/2) q[0];");
    same("u1(pi/4) q[0];", "t q[0];");
    same("rz(pi/4) q[0];", "t q[0];", distanceUpToPhase);
    same("ccx q[0], q[1], q[2];", "h q[2]; ccz q[0], q[1], q[2]; h q[2];");
    same("cu3(pi/3, pi/5, pi/7) q[0], q[1];", "cu(pi/3, pi/5, pi/7, 0) q[0], q[1];");
    // The usual decomposition of the Toffoli gate.
    same(
      "ccx q[0], q[1], q[2];",
      `h q[2]; cx q[1], q[2]; tdg q[2]; cx q[0], q[2]; t q[2]; cx q[1], q[2]; tdg q[2];
       cx q[0], q[2]; t q[1]; t q[2]; h q[2]; cx q[0], q[1]; t q[0]; tdg q[1]; cx q[0], q[1];`,
    );
  });

  it("reads registers and gates of OpenQASM 3", () => {
    const circuit = io.parseQasm(`OPENQASM 3.0; include "stdgates.inc";
      /* two registers */ qubit[2] q; qubit r; bit[2] c;
      U(π/2, 0, π) q[0]; cphase(pi/8) q[1], r;`);
    expect(list(circuit)).toEqual(["u3 0 1/2 0/1 1/1", "mcp 1,2 1/8"]);
  });

  it("reads the operators and constants of angles in OpenQASM 3", () => {
    const read = (text: string, version = 3) =>
      io.parseQasm(`OPENQASM ${version}.0; ${version === 3 ? "qubit[1] q" : "qreg q[1]"}; rz(${text}) q[0];`).gates[0]?.angles[0];
    const values: [string, Phase][] = [
      ["pi*2**3", phase(8)],
      ["pi/2**3", phase(1, 8)],
      ["pi*2**3**2", phase(512)], // from right to left
      ["pi*-2**2", phase(-4)], // before the sign
      ["pi*(-2)**2", phase(4)],
      ["pi*2.0**-3", phase(1, 8)],
      ["pi*2**-3.0", phase(1, 8)],
      ["tau/8", phase(1, 4)],
      ["τ/3", phase(2, 3)],
      ["3*pi/4", phase(3, 4)],
      ["6/2*pi", phase(3)],
      ["1.0/2*pi", phase(1, 2)],
      ["1/2.*pi", phase(1, 2)],
      ["pi*1/2", phase(1, 2)],
    ];
    for (const [text, value] of values) expect(read(text), text).toEqual(value);
    // Integers stay integers there, and ^ is not the power.
    for (const text of ["1/2*pi", "pi*(3/2)", "pi*(-3/2)", "pi*(1+2)/(4/3)", "pi*2**-1", "pi*2^3", "pi*(2**300/3)"]) {
      expect(codeOf(() => read(text)), text).toBe("Unsupported");
    }
    expect(codeOf(() => read("pi*(1/0)"))).toBe("ZeroDenominator");
    expect(codeOf(() => read("pi %% 2"))).toBe("ParseError");
    // OpenQASM 2 has only real numbers, ^, and pi.
    expect(read("1/2*pi", 2)).toEqual(phase(1, 2));
    expect(read("pi*2^-1", 2)).toEqual(phase(1, 2));
    for (const text of ["pi*2**3", "tau/8"]) expect(codeOf(() => read(text, 2)), text).toBe("ParseError");
    // A parameter of a gate hides the constant, and is not an integer.
    const own = io.parseQasm("OPENQASM 3.0; gate g(tau) a { rz(tau/2) a; } qubit q; g(1*pi) q;");
    expect(own.gates[0]?.angles).toEqual([phase(1, 2)]);
  });

  it("does not need the include", () => {
    expect(list(io.parseQasm("OPENQASM 2.0; qreg q[2]; h q[0]; CX q[0], q[1];"))).toEqual([
      "h 0",
      "cx 0,1",
    ]);
  });

  it("leaves out final measurements only on request", () => {
    const final = "creg c[3]; h q[0]; measure q[0] -> c[0]; x q[1]; measure q[1] -> c[1];";
    const ignore = { ignoreFinalMeasurements: true };
    expect(codeOf(() => qasm(final))).toBe("Unsupported");
    expect(list(qasm(final, ignore))).toEqual(["h 0", "x 1"]);
    expect(codeOf(() => qasm(`${final} x q[0];`, ignore))).toBe("Unsupported");
    expect(codeOf(() => qasm("creg c[2]; measure q -> c;", ignore))).toBe("ParseError");
  });

  it("names the line of an error", () => {
    const at = (body: string) => errorOf(() => qasm(body));
    expect(at("x q[0];\n\nfoo q[0];").message).toContain('line 6: unknown gate "foo"');
    expect(at("x q[3];").message).toContain("line 4");
    expect(at("rz(0.1) q[0];").message).toContain("line 4");
    for (const text of ["", "// nothing", "qreg q[1];", `OPENQASM 2.0; include "qelib1.inc';`]) {
      expect(codeOf(() => io.parseQasm(text)), text).toBe("ParseError");
    }
    for (const body of [
      "x q[0]", "x r[0];", "cx q[0];", "rz q[0];", "x(pi) q[0];", "qreg q[2];", "qreg Q[2];",
      "qreg pi[1];", "qreg r[0];", "x q[0.5];", "ccx q[0], q[1];", "rz(pi q[0];", "toString q[0];",
    ]) {
      expect(codeOf(() => qasm(body)), body).toBe("ParseError");
    }
    for (const body of ["reset q[0];", "creg c[1]; if (c == 1) x q[0];", "opaque g a;"]) {
      expect(codeOf(() => qasm(body)), body).toBe("Unsupported");
    }
    expect(codeOf(() => io.parseQasm("OPENQASM 4.0;"))).toBe("Unsupported");
    expect(codeOf(() => io.parseQasm('OPENQASM 2.0; include "my.inc";'))).toBe("Unsupported");
  });

  it("limits the expansion", () => {
    const doubling = Array.from({ length: 40 }, (_, i) =>
      i === 0 ? "gate g0 a { x a; }" : `gate g${i} a { g${i - 1} a; g${i - 1} a; }`,
    );
    const text = `${doubling.join("\n")} g39 q[0];`;
    expect(codeOf(() => qasm(text, { maxGates: 1000 }))).toBe("CircuitLimit");
  });
});

describe("the .qc and .tfc formats", () => {
  const QC = "# comment\n.v a b c anc\n.i a b c\n.o a b c\n\nBEGIN\n";

  it("prepares explicit constants in variable order, including ones", () => {
    const text = ".v a,b,c,d\n.i b,d\n.c 10\nBEGIN\nt2 a,b\nEND";
    for (const options of [{}, { zeroAncillas: true }]) {
      const circuit = io.parseQc(text, options);
      expect(circuit.inputs).toEqual([1, 3]);
      expect(list(circuit)).toEqual(["init 0", "x 0", "init 2", "cx 0,1"]);
      expect([...circuitColumn(circuit, 0)]).toEqual([
        ...Array(24).fill(0), 1, 0, ...Array(6).fill(0),
      ]);
    }
    expect(codeOf(() => io.parseQc(text, { maxGates: 3 }))).toBe("CircuitLimit");
    for (const header of [
      ".v a,b\n.i a\n.c 2", ".v a,b\n.i a\n.c 01",
      ".v a,b\n.i a\n.c", ".v a,b\n.c 1",
      ".v a,b\n.i a\n.c 0\n.c 1",
    ]) expect(codeOf(() => io.parseQc(`${header}\nBEGIN\nEND`)), header).toBe("ParseError");
  });

  it("reads gates with any number of controls", () => {
    const text = `${QC}H a\nT* b # inverse\nP c\ntof a\ntof a b\ntof a b c\nZ a b c\nZd a b\nswap a c\nEND\n`;
    expect(list(io.parseQc(text))).toEqual([
      "h 0", "tdg 1", "s 2", "x 0", "cx 0,1", "mcx 0,1,2", "mcp 0,1,2 1/1", "cz 0,1", "swap 0,2",
    ]);
    const tfc = ".v a,b,c\n.i a,b,c\nBEGIN\nt1 c\nt2 a,b\nt3 c,b,a\nf3 a,b,c\nEND\n";
    expect(list(io.parseQc(tfc))).toEqual(["x 2", "cx 0,1", "mcx 2,1,0", "cswap 0,1,2"]);
  });

  it("starts ancillas in the state 0 only on request", () => {
    const text = `${QC}tof a b anc\nEND\n`;
    expect(io.parseQc(text).inputs).toEqual([0, 1, 2, 3]);
    const circuit = io.parseQc(text, { zeroAncillas: true });
    expect(circuit.inputs).toEqual([0, 1, 2]);
    expect(list(circuit)).toEqual(["init 3", "mcx 0,1,3"]);
    const { graph, factor } = circuit.toGraph();
    expect(graph.snapshot().inputs.length).toBe(3);
    // a = b = 1, c = 0 gives anc = 1.
    const column = graphColumn(graph.snapshot(), 6, factor);
    expect(column[2 * 0b1101]).toBeCloseTo(1);
  });

  it("rejects malformed files", () => {
    for (const body of ["H d", "H", "tof a a", "t2 a b c"]) {
      const error = errorOf(() => io.parseQc(`${QC}${body}\nEND\n`));
      expect([error.code, error.message.includes("line 7")], body).toEqual(["ParseError", true]);
    }
    expect(codeOf(() => io.parseQc(`${QC}foo a\nEND\n`))).toBe("Unsupported");
    expect(codeOf(() => io.parseQc(QC))).toBe("ParseError");
    expect(codeOf(() => io.parseQc(".v a\nH a\nEND"))).toBe("ParseError");
  });
});

describe("Quipper", () => {
  it("preserves the declared output order", () => {
    const circuit = io.parseQuipper("Inputs: 4:Qbit, 8:Qbit, 9:Qbit\nOutputs: 9:Qbit, 4:Qbit, 8:Qbit");
    // Input |100> leaves as |010> in the declared output order.
    expect([...circuitColumn(circuit, 4)]).toEqual([
      ...Array(4).fill(0), 1, 0, ...Array(10).fill(0),
    ]);
    const { graph, factor } = circuit.toGraph();
    expect(distance(graphColumn(graph.snapshot(), 4, factor), circuitColumn(circuit, 4))).toBeLessThan(1e-9);
    graph.dispose();
  });

  it("reads calls without wires and compares wire lists independently of whitespace", () => {
    const empty = 'Inputs: none\nSubroutine["S"] () -> ()\nOutputs: none\nSubroutine: "S"\nInputs: none\nOutputs: none';
    expect(list(io.parseQuipper(empty))).toEqual([]);
    const text = 'Inputs: 0:Qbit, 1:Qbit\nSubroutine["S"] (0, 1) -> (0,1)\nOutputs: 0:Qbit, 1:Qbit\nSubroutine: "S"\nInputs: 4:Qbit, 6:Qbit\nQGate["not"](6) with controls=[+4]\nOutputs: 4:Qbit, 6:Qbit';
    expect(list(io.parseQuipper(text))).toEqual(["cx 0,1"]);
  });

  it("rejects aliased subroutine operands and duplicate boundary wires", () => {
    const text = 'Inputs: 0:Qbit\nSubroutine["S"] (0,0) -> (0,0)\nOutputs: 0:Qbit\nSubroutine: "S"\nInputs: 4:Qbit, 6:Qbit\nQGate["X"](4)\nQGate["X"](6)\nOutputs: 4:Qbit, 6:Qbit';
    expect(codeOf(() => io.parseQuipper(text))).toBe("ParseError");
    expect(codeOf(() => io.parseQuipper("Inputs: 0:Qbit\nOutputs: 0:Qbit, 0:Qbit"))).toBe("ParseError");
    expect(codeOf(() => io.parseQuipper('Inputs: 0:Qbit\nQGate["H",0.5](0)\nOutputs: 0:Qbit'))).toBe("ParseError");
  });

  it("counts both gates of one-valued initialization and termination", () => {
    const initOne = "Inputs: none\nQInit1(5)\nOutputs: 5:Qbit";
    const termOne = "Inputs: 5:Qbit\nQTerm1(5)\nOutputs: none";
    for (const text of [initOne, termOne]) {
      expect(codeOf(() => io.parseQuipper(text, { maxGates: 1 }))).toBe("CircuitLimit");
      expect(io.parseQuipper(text, { maxGates: 2 }).gates).toHaveLength(2);
    }
    expect([...circuitColumn(io.parseQuipper(initOne), 0)]).toEqual([0, 0, 1, 0]);
    expect([...circuitColumn(io.parseQuipper(termOne), 0)]).toEqual([0, 0]);
    expect([...circuitColumn(io.parseQuipper(termOne), 1)]).toEqual([1, 0]);
  });

  it("reads gates, controls and rotations", () => {
    const circuit = io.parseQuipper(`Inputs: 3:Qbit, 7:Qbit
      Comment["ENTER"](3:"q")
      QGate["S"]*(3) with nocontrol
      QGate["not"](7) with controls=[-3] with nocontrol
      QGate["Z"](3) with controls=[+7]
      QRot["exp(-i%Z)",0.0](7)
      Outputs: 3:Qbit, 7:Qbit`);
    expect(list(circuit)).toEqual(["sdg 0", "x 0", "cx 0,1", "x 0", "cz 1,0", "rz 1 0/1"]);
  });

  it("reads a rotation by twice its angle", () => {
    const text = `Inputs: 0:Qbit\nQRot["exp(-i%Z)",${Math.PI / 8}](0)\nOutputs: 0:Qbit`;
    expect(codeOf(() => io.parseQuipper(text))).toBe("InexactAngle");
    const circuit = io.parseQuipper(text, { approximateAngles: true });
    expect(difference(circuit, io.parseQasm("OPENQASM 2.0; qreg q[1]; rz(pi/4) q[0];"))).toBeLessThan(1e-9);
  });

  it("starts and ends ancillas", () => {
    const circuit = io.parseQuipper(`Inputs: 0:Qbit, 1:Qbit
      QInit0(5)
      QGate["not"](5) with controls=[+0,+1] with nocontrol
      QGate["S"](5)
      QGate["not"](5) with controls=[+0,+1] with nocontrol
      QTerm0(5)
      Outputs: 0:Qbit, 1:Qbit`);
    expect(circuit.qubits).toBe(3);
    const expected = io.parseQasm("OPENQASM 2.0; qreg q[2]; cp(pi/2) q[0], q[1];");
    expect(difference(circuit, expected)).toBeLessThan(1e-9);
  });

  const nested = (repeat: string) => `Inputs: 0:Qbit, 1:Qbit
    Subroutine(x${repeat})["S", shape "([Q],[Q])"] (1,0) -> (1,0) with nocontrol
    Outputs: 0:Qbit, 1:Qbit

    Subroutine: "S"
    Shape: "([Q],[Q])"
    Controllable: no
    Inputs: 4:Qbit, 6:Qbit
    QGate["not"](6) with controls=[+4] with nocontrol
    QGate["H"](4) with nocontrol
    Outputs: 4:Qbit, 6:Qbit`;

  it("expands subroutines, or reads one of them", () => {
    expect(list(io.parseQuipper(nested("2")))).toEqual(["cx 1,0", "h 1", "cx 1,0", "h 1"]);
    const error = errorOf(() => io.parseQuipper(nested("160000400")));
    expect(error.code).toBe("CircuitLimit");
    expect(error.message).toContain("one of: S");
    const inner = io.parseQuipper(nested("160000400"), { subroutine: "S" });
    expect(list(inner)).toEqual(["cx 0,1", "h 0"]);
    expect(codeOf(() => io.parseQuipper(nested("1"), { subroutine: "T" }))).toBe("ParseError");
  });

  it("rejects what it cannot represent", () => {
    const code = (line: string, inputs = "0:Qbit, 1:Qbit") =>
      codeOf(() => io.parseQuipper(`Inputs: ${inputs}\n${line}\nOutputs: ${inputs}`));
    expect(code("QMeas(0)")).toBe("Unsupported");
    expect(code('QGate["W"](0,1)')).toBe("Unsupported");
    expect(code('QGate["H"](0)', "0:Cbit")).toBe("Unsupported");
    expect(code('QGate["H"](0')).toBe("ParseError");
    expect(code('QGate["H"](9)')).toBe("ParseError");
    expect(code("QInit0(4)")).toBe("ParseError"); // missing in the outputs
    expect(codeOf(() => io.parseQuipper("Inputs: 0:Qbit"))).toBe("ParseError");
  });
});

describe("diagrams in JSON", () => {
  const vertices = [
    { id: 0, t: 0, pos: [0, 0] },
    { id: 4, t: 1, pos: [1, 0], phase: "3π/4" },
    { id: 7, t: 2, pos: [2, 0], phase: "π" },
    { id: 9, t: 0, pos: [3, 0] },
  ];
  const base = {
    version: 2, backend: "simple", inputs: [0], outputs: [9], vertices,
    edges: [[0, 4, 1], [4, 7, 2], [7, 9, 1]],
  };
  const read = (data: object) => io.parseGraph(JSON.stringify(data));

  it("reads vertices, edges and the scalar", () => {
    const scalar = { power2: -3, phase: "1/4", phasenodes: ["1/2"] };
    const { graph, factor } = read({ ...base, scalar });
    const { vertices: found, edges } = graph.snapshot();
    expect(found.map((v) => v.type)).toEqual(["boundary", "Z", "X", "boundary", "Z"]);
    expect(found.map((v) => v.phase)).toEqual([
      undefined, phase(3, 4), phase(1), undefined, phase(1, 2),
    ]);
    expect(edges.map((e) => e.type)).toEqual(["plain", "hadamard", "plain"]);
    expect(factor).toEqual({ sqrt2Power: -3n, phase: phase(1, 4) });
  });

  it("reads the older format", () => {
    const annotation = (x: number, y: number, input: boolean) => ({
      annotation: { boundary: true, coord: [x, y], input, output: !input },
    });
    const { graph } = read({
      wire_vertices: { b0: annotation(0, -1, true), b1: annotation(0, 0, true), b2: annotation(3, 0, false) },
      node_vertices: {
        v0: { annotation: { coord: [1, 0] }, data: { type: "Z", value: "7\\pi/4" } },
        v1: { annotation: { coord: [2, 0] }, data: { type: "hadamard" } },
      },
      undir_edges: {
        e0: { src: "b0", tgt: "v0" }, e1: { src: "b1", tgt: "v0" },
        e2: { src: "v0", tgt: "v1" }, e3: { src: "v1", tgt: "b2" },
      },
    });
    const { inputs, vertices: found } = graph.snapshot();
    expect(found.map((v) => v.type)).toEqual(["boundary", "boundary", "boundary", "Z", "H"]);
    expect(found[3]?.phase).toEqual(phase(7, 4));
    expect(inputs).toEqual([found[1]?.id, found[0]?.id]); // from top to bottom
  });

  it("rejects what it cannot represent", () => {
    const changed = (vertex: object) => ({ ...base, vertices: [...vertices, { id: 11, pos: [0, 0], ...vertex }] });
    expect(codeOf(() => read(changed({ t: 3 })))).toBe("Unsupported"); // an H-box
    expect(codeOf(() => read(changed({ t: 1, phase: "a+b" })))).toBe("Unsupported");
    expect(codeOf(() => read(changed({ t: 1, is_ground: true })))).toBe("Unsupported");
    expect(codeOf(() => read({ ...base, scalar: { power2: 0, phase: "0", floatfactor: "0.5" } }))).toBe("Unsupported");
    expect(codeOf(() => read({ ...base, version: 3 }))).toBe("Unsupported");
    expect(codeOf(() => read({ ...base, edges: [[0, 5, 1]] }))).toBe("ParseError");
    expect(codeOf(() => io.parseGraph("{"))).toBe("ParseError");
    expect(codeOf(() => io.parseGraph("[]"))).toBe("ParseError");
  });
});

it("tells the formats apart", () => {
  const texts = [
    "// a comment\nOPENQASM 2.0;\nqreg q[1]; x q[0];",
    "# a comment\n.v a\n.i a\nBEGIN\nX a\nEND",
    'Inputs: 0:Qbit\nQGate["not"](0) with nocontrol\nOutputs: 0:Qbit',
  ];
  for (const text of texts) {
    expect(list(io.parseCircuit(text))).toEqual(["x 0"]);
    expect(list(io.parseCircuit(text.replaceAll("\n", "\r\n")))).toEqual(["x 0"]);
  }
  expect(codeOf(() => io.parseCircuit("hello"))).toBe("ParseError");
});

describe("details that change the circuit or the diagram", () => {
  const caller = (call: string, inner = "0:Qbit, 1:Qbit", body = "") =>
    `Inputs: 0:Qbit, 1:Qbit\n${call}\nOutputs: 0:Qbit, 1:Qbit\n
     Subroutine: "S"\nShape: "Q"\nControllable: no
     Inputs: 0:Qbit, 1:Qbit\n${body}\nOutputs: ${inner}`;

  it("rejects Quipper subroutines that permute wires or are inverted", () => {
    const code = (...parts: Parameters<typeof caller>) => codeOf(() => io.parseQuipper(caller(...parts)));
    const call = 'Subroutine["S", shape "Q"] (0,1) -> (0,1)';
    expect(list(io.parseQuipper(caller(call, undefined, 'QGate["H"](1)')))).toEqual(["h 1"]);
    expect(code('Subroutine["S", shape "Q"] (0,1) -> (1,0)')).toBe("Unsupported");
    expect(code('Subroutine["S", shape "Q"]* (0,1) -> (0,1)')).toBe("Unsupported");
    expect(code(call, "1:Qbit, 0:Qbit")).toBe("Unsupported");
  });

  it("rejects a Quipper output that does not exist", () => {
    expect(codeOf(() => io.parseQuipper("Inputs: 0:Qbit\nOutputs: 0:Qbit, 9:Qbit"))).toBe("ParseError");
  });

  it("limits repeated lines without gates", () => {
    const comments = Array.from({ length: 100 }, () => "Comment").join("\n");
    const text = caller('Subroutine(x100000)["S", shape "Q"] (0,1) -> (0,1)', undefined, comments);
    expect(codeOf(() => io.parseQuipper(text))).toBe("CircuitLimit");
    const empty = "OPENQASM 2.0; qreg q[900000]; gate e a {} e q; e q; e q;";
    expect(codeOf(() => io.parseQasm(empty))).toBe("CircuitLimit");
  });

  it("reads P* and several .i lines of a .qc file", () => {
    const text = ".v a b c\n.i a\n.i b\nBEGIN\nP* a\nS* b\nEND";
    expect(list(io.parseQc(text))).toEqual(["sdg 0", "sdg 1"]);
    expect(io.parseQc(text, { zeroAncillas: true }).inputs).toEqual([0, 1]);
  });

  it("orders numbered inputs of the older format by number, not by position", () => {
    const input = (number: number, y: number) => ({ annotation: { boundary: true, coord: [0, y], input: number } });
    const { graph } = io.parseGraph(JSON.stringify({
      wire_vertices: { a: input(1, 0), b: input(0, -1) },
      node_vertices: { v: { data: { type: "Z" } } },
      undir_edges: { e: { src: "a", tgt: "v" }, f: { src: "b", tgt: "v" } },
    }));
    const { inputs, vertices } = graph.snapshot();
    expect(inputs).toEqual([vertices[1]?.id, vertices[0]?.id]);
  });

  it("validates a diagram", () => {
    // A boundary vertex that is neither an input nor an output.
    const text = '{"version":2,"vertices":[{"id":0,"t":0},{"id":1,"t":1}],"edges":[[0,1,1]],"inputs":[],"outputs":[]}';
    expect(codeOf(() => io.parseGraph(text))).toBe("InvalidBoundary");
  });
});

describe("rarer errors and forms", () => {
  it("OpenQASM", () => {
    expect(errorOf(() => qasm("measure q[0] -> c[0];")).message).toContain('no classical register "c"');
    expect(list(io.parseQasm("OPENQASM 3.0; gate mine a { h a; } qubit[1] q; mine q[0];"))).toEqual(["h 0"]);
    for (const body of ["c3x q[0], q[1], q[2];", "gate g a { x a; } g q[0], q[1];", "gate g a, b { cx a, b; } g q[0], q[0];"]) {
      expect(codeOf(() => qasm(body)), body).toBe("ParseError");
    }
  });

  it("angles that are not exact", () => {
    const rounded = (text: string) => {
      const { numerator, denominator } = angle(text, { approximateAngles: true }) as Phase;
      return (Number(numerator) / Number(denominator)) * Math.PI;
    };
    const cases: [string, number][] = [
      ["sin(1)+1", Math.sin(1) + 1],
      ["1-sin(1)", 1 - Math.sin(1)],
      ["sin(1)*2", Math.sin(1) * 2],
      ["1/sin(1)", 1 / Math.sin(1)],
      ["sin(1)/2", Math.sin(1) / 2],
      ["1/pi", 1 / Math.PI],
      ["(1+pi)/pi", (1 + Math.PI) / Math.PI],
      ["sin(1)/pi", Math.sin(1) / Math.PI],
      ["pi*pi", Math.PI ** 2],
      ["2^0.5", Math.SQRT2],
      ["pi^2", Math.PI ** 2],
      ["2^sin(1)", 2 ** Math.sin(1)],
      ["sin(1)^2", Math.sin(1) ** 2],
      ["(1/3)^300*3^300", 1],
      // The parts fit in 256 bits, and the results do not.
      ["(1/3)^165*3^165", 1],
      ["(1+1/3^150)+(1+1/7^90)", 2],
      ["(2*pi+pi/3^150)/(pi+pi/7^90)", 2],
      ["(-2)^3", -8],
      [`0.${"1".repeat(300)}`, 1 / 9],
      [`${"3".repeat(100)}/${"7".repeat(100)}`, 3 / 7],
    ];
    for (const [text, value] of cases) expect(rounded(text), text).toBeCloseTo(value, 12);
    expect(angle("3*pi/pi*pi")).toEqual(phase(3));
  });

  it(".qc", () => {
    expect(codeOf(() => io.parseQc(".v a,b,c,d\n.i b,d\n.c 10\nBEGIN\nEND", { maxGates: 2 }))).toBe("CircuitLimit");
    expect(list(io.parseQc(".v a b\n.ol a b\nBEGIN\ncnot a b\nEND"))).toEqual(["cx 0,1"]);
    expect(errorOf(() => io.parseQc(".v a b")).message).toContain('missing "BEGIN"');
    expect(errorOf(() => io.parseQc(".v a b\nBEGIN")).message).toContain('missing "END"');
    expect(codeOf(() => io.parseQc(".v a b c\nBEGIN\ncnot a b c\nEND"))).toBe("Unsupported");
  });

  it("Quipper", () => {
    const main = (body: string, wires = "0:Qbit, 1:Qbit") => `Inputs: ${wires}\n${body}\nOutputs: ${wires}`;
    const message = (text: string, options?: io.ParseOptions) => errorOf(() => io.parseQuipper(text, options)).message;
    expect(message("")).toContain('missing "Inputs:"');
    expect(message(main("", "99999999999999999999:Qbit"))).toContain("invalid wire");
    expect(message(main('QGate["H"](0,,1)'))).toContain("an empty or invalid wire");
    const again = "QTerm0(0) with nocontrol\nQInit0(0) with nocontrol";
    expect(list(io.parseQuipper(main(again)))).toEqual(["term 0", "init 0"]);
    const crossed = "Inputs: 0:Qbit, 1:Qbit\nOutputs: 1:Qbit, 0:Qbit";
    expect(list(io.parseQuipper(crossed, { maxGates: 1 }))).toEqual(["swap 0,1"]);
    expect(errorOf(() => io.parseQuipper(crossed, { maxGates: 0 })).code).toBe("CircuitLimit");
    const inner = (gate: string) => `\nSubroutine: "S"\nInputs: 0:Qbit\n${gate}\nOutputs: 0:Qbit`;
    expect(message(main('Subroutine["S"] (0,1) -> (0,1)') + inner('QGate["H"](0)'))).toContain("wrong number of wires");
    expect(message(main('Subroutine["S"] (0) -> (0)') + inner('QGate["H"](5)'))).toContain("no wire 5");
  });

  it("JSON diagrams of the older format with vertices without data", () => {
    const text = JSON.stringify({
      wire_vertices: {},
      node_vertices: { a: {}, b: { data: { value: "\\pi/2" } }, c: { data: { type: "X" } } },
      undir_edges: {},
    });
    const { vertices } = io.parseGraph(text).graph.snapshot();
    expect(vertices.map(({ type }) => type)).toEqual(["Z", "Z", "X"]);
    expect(vertices[1]?.phase).toEqual(phase(1, 2));
  });
});

describe("limits and malformed files", () => {
  const message = (action: () => unknown) => errorOf(action).message;

  it("name the malformed part of a Quipper file", () => {
    const parse = (text: string) => message(() => io.parseQuipper(text));
    const wires = "0:Qbit, 1:Qbit";
    expect(parse("Inputs: 0:Qbit, x\nOutputs: 0:Qbit")).toContain('line 1: unexpected "x"');
    expect(parse(`Outputs: ${wires}`)).toContain('line 1: missing "Inputs:"');
    expect(parse(`Inputs: ${wires}\nInputs: ${wires}\nOutputs: ${wires}`)).toContain('line 2: missing "Outputs:"');
    expect(parse(`QGate["H"](0)\nInputs: ${wires}\nOutputs: ${wires}`)).toContain('line 1: unexpected "QGate["H"](0)"');
    const control = `Inputs: ${wires}\nQGate["not"](0) with controls=[x1]\nOutputs: ${wires}`;
    expect(parse(control)).toContain('line 2: unexpected control "x1"');
    expect(parse(`Inputs: ${wires}\nnonsense\nOutputs: ${wires}`)).toContain('line 2: "nonsense"');
  });

  it("name what is repeated or missing in a Quipper file", () => {
    const parse = (text: string) => message(() => io.parseQuipper(text));
    const block = "Inputs: 0:Qbit\nOutputs: 0:Qbit\n";
    expect(parse("Inputs: 0:Qbit\nQGate[\"H\"](0)")).toContain('missing "Outputs:"');
    expect(parse(block + block)).toContain("line 3: a second main circuit");
    const named = `Subroutine: "S"\n${block}`;
    expect(parse(block + named + named)).toContain('a second subroutine "S"');
  });

  it("name the version of a diagram that cannot be read", () => {
    for (const text of ['{"version":3,"wire_vertices":{}}', "{}"]) {
      const error = errorOf(() => io.parseGraph(text));
      expect([error.code, error.message.includes("format version")]).toEqual(["Unsupported", true]);
    }
  });

  it("name the malformed part of an OpenQASM or .qc file", () => {
    const qasm = (body: string) => message(() => io.parseQasm(`OPENQASM 2.0;\ninclude "qelib1.inc";\n${body}`));
    expect(qasm("qreg q[1.5];")).toContain('line 3: expected an integer but found "1.5"');
    expect(qasm("qreg q[2];\nh q[0.0];")).toContain('line 4: expected an integer but found "0.0"');
    expect(qasm("qreg q(1);")).toContain("line 3: expected \"[\" but found \"(\"");
    expect(qasm("qreg q[1);")).toContain('line 3: expected "]" but found ")"');
    const qc = message(() => io.parseQc(".v a,b\n.c 1\nBEGIN\nEND"));
    expect(qc).toContain("line 2: .c requires an .i list");
  });

  it("count repeated Quipper subroutines once each", () => {
    // Without the known sizes, this takes 2^60 steps.
    const blocks = Array.from({ length: 60 }, (_, i) => {
      const call = `Subroutine["S${i + 1}"] (0) -> (0)`;
      return `Subroutine: "S${i}"\nInputs: 0:Qbit\n${i < 59 ? `${call}\n${call}` : ""}\nOutputs: 0:Qbit`;
    });
    const text = `Inputs: 0:Qbit\nSubroutine["S0"] (0) -> (0)\nOutputs: 0:Qbit\n${blocks.join("\n")}`;
    expect(codeOf(() => io.parseQuipper(text))).toBe("CircuitLimit");
  });

  it("reject other text as OpenQASM", () => {
    expect(message(() => io.parseQasm("QASM 2.0; qreg q[1];"))).toContain('does not start with "OPENQASM"');
  });

  it("allow exactly the documented sizes", () => {
    expect(io.parseQasm("OPENQASM 2.0; qreg q[1000000];").qubits).toBe(1_000_000);
    expect(codeOf(() => io.parseQasm("OPENQASM 2.0; qreg q[1000001];"))).toBe("CircuitLimit");
    const ancillas = ".v a,b,c,d\n.i b,d\n.c 10\nBEGIN\nEND";
    expect(io.parseQc(ancillas, { maxGates: 3 }).gates.length).toBe(3);
    // Exact numbers have at most 256 bits, and exact powers an exponent of at most 1000.
    expect(angle("pi*2^255")).toEqual({ numerator: 2n ** 255n, denominator: 1n });
    expect(codeOf(() => angle("pi*2^256"))).toBe("InexactAngle");
    expect(angle("pi*1^1000")).toEqual(phase(1));
    expect(codeOf(() => angle("pi*1^1001"))).toBe("InexactAngle");
  });

  it("reject a .qc file with a named circuit", () => {
    expect(codeOf(() => io.parseQc(".v a\nBEGIN sub\nH a\nEND"))).toBe("Unsupported");
    expect(io.parseQc(".v\nBEGIN\nEND").qubits).toBe(0);
  });

  it("reject JSON of another shape and phases that would be rounded", () => {
    const diagram = (phase: unknown) => JSON.stringify({ version: 2, vertices: [{ id: 0, t: 1, phase }], edges: [] });
    for (const text of ["null", "5", "[]", '"text"', '{"version":2,"vertices":[null],"edges":[]}', '{"version":2,"vertices":[5],"edges":[]}']) {
      expect(codeOf(() => io.parseGraph(text)), text).toBe("ParseError");
    }
    expect(codeOf(() => io.parseGraph(diagram(`0.${"1".repeat(300)}`)))).toBe("InexactAngle");
    expect(io.parseGraph(diagram(Number.MAX_SAFE_INTEGER)).graph.snapshot().vertices[0]?.phase).toEqual(phase(1));
    expect(codeOf(() => io.parseGraph(diagram(Number.MAX_SAFE_INTEGER + 1)))).toBe("ParseError");
  });
});
