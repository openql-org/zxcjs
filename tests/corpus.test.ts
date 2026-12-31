// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Reads all files of the `circuits` directory of PyZX. The files come from several sources and
// are not part of this repository, so this runs only when PYZX_CIRCUITS gives their location.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { type Circuit, GeoZxError, init, io } from "../src/node.js";
import { circuitColumn, distance, distanceUpToPhase, graphColumn, outputsOf, place, run } from "./simulate.js";

const root = process.env.PYZX_CIRCUITS;

/** Largest number of gates times amplitudes in the comparisons. */
const MAX_WORK = 2 ** 21;
const work = (circuit: Circuit) => circuit.gates.length * 2 ** circuit.qubits;
/** Largest circuit whose diagram is validated, since the time grows with the square of the size. */
const MAX_VALIDATED_GATES = 2000;

function list(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? list(path) : [path];
  });
}

const OPTIONS = { approximateAngles: true, ignoreFinalMeasurements: true };

describe.skipIf(root === undefined)("the circuits of PyZX", () => {
  const circuits = new Map<string, Circuit>();
  /** Qubits that the file does not say to be 0 at the start. */
  const inputs = new Map<string, readonly number[]>();
  const failures = new Map<string, string>();
  let diagrams = 0;

  beforeAll(async () => {
    await init();
    for (const path of list(root as string)) {
      const name = relative(root as string, path);
      if (name.endsWith(".inc")) continue; // a library of gates, not a circuit
      const text = readFileSync(path, "utf8");
      try {
        if (/\.(zxg|qgraph)$/.test(name)) {
          io.parseGraph(text).graph.dispose();
          diagrams += 1;
        } else {
          circuits.set(name, io.parseCircuit(text, OPTIONS));
          inputs.set(name, io.parseCircuit(text, { ...OPTIONS, zeroAncillas: true }).inputs);
        }
      } catch (error) {
        if (!(error instanceof GeoZxError)) throw error;
        failures.set(name, error.message);
      }
    }
    console.log(`read ${circuits.size} circuits and ${diagrams} diagrams`);
    for (const [name, message] of failures) console.log(`not read: ${name}: ${message.slice(0, 150)}`);
  }, 300_000);

  it("reads every file that is not damaged or unsupported", () => {
    expect(circuits.size).toBeGreaterThan(0);
    for (const [name, message] of failures) expect(`${name}: ${message}`).toMatch(EXPECTED);
  });

  it("translates every circuit to a diagram", { timeout: 600_000 }, () => {
    let validated = 0;
    for (const circuit of circuits.values()) {
      // The largest circuit needs more vertices than the default allows.
      const { graph } = circuit.toGraph({ maxVertices: 4_000_000 });
      if (circuit.gates.length <= MAX_VALIDATED_GATES) {
        graph.validate();
        validated += 1;
      }
      graph.dispose();
    }
    console.log(`translated ${circuits.size} circuits, validated ${validated}`);
  });

  it("reads the subroutines of circuits that are too large to expand", { timeout: 600_000 }, () => {
    let [read, large] = [0, 0];
    for (const [name, message] of failures) {
      const names = /to one of: (.*)$/.exec(message)?.[1]?.split(", ") ?? [];
      const text = names.length > 0 ? readFileSync(join(root as string, name), "utf8") : "";
      for (const subroutine of names) {
        try {
          const circuit = io.parseCircuit(text, { ...OPTIONS, subroutine });
          expect(circuit.gates.length, name).toBeGreaterThan(0);
          read += 1;
        } catch (error) {
          if (!(error instanceof GeoZxError) || error.code !== "CircuitLimit") throw error;
          large += 1;
        }
      }
    }
    console.log(`read ${read} subroutines; ${large} are too large`);
  });

  it("keeps the linear map in the translation", { timeout: 600_000 }, () => {
    let compared = 0;
    for (const [name, circuit] of circuits) {
      if (circuit.qubits > 10 || circuit.gates.length > 500 || work(circuit) > MAX_WORK) continue;
      const { graph, factor } = circuit.toGraph();
      const snapshot = graph.snapshot();
      graph.dispose();
      const column = 2 ** circuit.inputs.length - 1;
      const difference = distance(
        circuitColumn(circuit, column),
        graphColumn(snapshot, column, factor),
      );
      expect(difference, name).toBeLessThan(1e-9);
      compared += 1;
    }
    console.log(`compared ${compared} circuits with their diagrams`);
    expect(compared).toBeGreaterThan(0);
  });

  it("gives the same map for the versions of one circuit", { timeout: 600_000 }, () => {
    let compared = 0;
    const different: string[] = [];
    const groups = new Map<string, [string, Circuit][]>();
    for (const [name, circuit] of circuits) {
      if (work(circuit) > MAX_WORK) continue;
      const base = basename(name).replace(/(_before|_after|_after_light|_after_heavy)$/, "");
      const key = base.replace(/(_tpar|_pyzx|_pyzxtodd)?\.(qc|qasm|tfc)$/, " as a file with an extension");
      groups.set(key, [...(groups.get(key) ?? []), [name, circuit]]);
    }
    for (const group of groups.values()) {
      // Optimized versions come last, so that they are compared with an original.
      const optimized = ([name]: [string, Circuit]) => Number(/_tpar|_pyzx|\bout\/|_after/.test(name));
      const [first, ...others] = group.sort((a, b) => optimized(a) - optimized(b));
      for (const [name, circuit] of others) {
        const [reference, expected] = first as [string, Circuit];
        compared += 1;
        const common = (inputs.get(reference) ?? []).filter((q) => inputs.get(name)?.includes(q));
        if (DIFFERENT.test(name) === sameMap(expected, circuit, common)) different.push(`${reference} and ${name}`);
      }
    }
    console.log(`compared ${compared} pairs; unexpected: ${different.join(", ") || "none"}`);
    expect(compared).toBeGreaterThan(0);
    expect(different).toEqual([]);
  });
});

/**
 * Compares two circuits on a state without symmetry, up to a global phase. Qubits other than
 * `inputs` start in the state 0, and qubits that only one circuit has must end in it.
 */
function sameMap(a: Circuit, b: Circuit, inputs: readonly number[]): boolean {
  const total = Math.max(a.outputs.length, b.outputs.length);
  const [x, y] = [a, b].map((circuit) => {
    const state = new Float64Array(2 ** (circuit.qubits + 1));
    const size = 2 ** inputs.length;
    for (let i = 0; i < size; i += 1) {
      const at = 2 * place(i, inputs, circuit.qubits);
      state[at] = Math.sin(1 + i * i) / Math.sqrt(size);
      state[at + 1] = Math.cos(3 * i) / Math.sqrt(size);
    }
    const result = outputsOf(circuit, run(circuit, state));
    const step = 2 ** (total - circuit.outputs.length);
    const padded = new Float64Array(result.length * step);
    for (let i = 0; i < result.length; i += 2) padded.set(result.subarray(i, i + 2), i * step);
    return padded;
  });
  return distanceUpToPhase(x as Float64Array, y as Float64Array) < 1e-6;
}

/** Files that cannot be read, with the reason. */
const EXPECTED = new RegExp(
  [
    "cycle_17_3.*a qubit is used twice", // a Toffoli gate whose control is its target
    "mod_adder_1048576.*a qubit is used twice",
    "shor_2_21.*(without a qubit|unknown gate)", // gates without operands
    "^(feyn_bench/out|optimized)/.*the format of the circuit is not known", // empty files
    "^feyn_bench/qasm/invalid/", // invalid on purpose
    'Unsupported: line \\d+: "(if|reset)"',
    "^PF/.*CircuitLimit: .*the expansion to \\d+ gates is more than maxGates allows",
  ].join("|"),
);

/**
 * Optimized circuits whose map differs from that of the original, also with the ancillas in the
 * state 0. The original agrees with its versions in the other formats.
 */
const DIFFERENT = /\/(mod_mult_55_tpar|mod_red_21_tpar|grover_5_tpar)\.qc$|out\/grover_5\.qc$/;
