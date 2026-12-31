// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Reads a circuit, writes it in other formats, and stores a diagram.
import assert from "node:assert/strict";
import { analysis, GeoZxError, init, io } from "@zxcjs/zxcjs";

await init();

const circuit = io.parseCircuit(`
  OPENQASM 2.0;
  include "qelib1.inc";
  gate majority a, b, c { cx c, b; cx c, a; ccx a, b, c; }
  qreg q[3];
  majority q[0], q[1], q[2];
  t q[2];
`);

const files = { qasm: io.writeQasm(circuit), qc: io.writeQc(circuit), quipper: io.writeQuipper(circuit) };
for (const [format, text] of Object.entries(files)) {
  console.log(`--- ${format}\n${text.trimEnd()}`);
  // parseCircuit recognizes the format by its content.
  assert.equal(analysis.equivalence(circuit, io.parseCircuit(text)).type, "equal");
}

// Diagrams are stored as JSON, together with the factor that toGraph returns.
const { graph, factor } = circuit.toGraph();
const text = io.writeGraph(graph, factor);
const copy = io.parseGraph(text);
console.log(`--- diagram: ${text.length} characters, ${copy.graph.snapshot().vertices.length} vertices`);
graph.multiply(factor);
copy.graph.multiply(copy.factor);
assert.deepEqual(copy.graph.evaluate(), graph.evaluate());
graph.dispose();
copy.graph.dispose();

// Angles that are not rational multiples of π are never rounded silently.
const inexact = "OPENQASM 2.0; include \"qelib1.inc\"; qreg q[1]; rz(0.3) q[0];";
assert.throws(
  () => io.parseCircuit(inexact),
  (error) => error instanceof GeoZxError && error.code === "InexactAngle",
);
const [rounded] = io.parseCircuit(inexact, { approximateAngles: true }).gates;
console.log("rz(0.3) is rounded on request:", rounded?.angles[0]);
