// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import type { Circuit } from "../circuit/circuit.js";
import { GeoZxError } from "../errors.js";
import type { ParseOptions } from "./options.js";
import { parseQasm } from "./qasm.js";
import { parseQc } from "./qc.js";
import { parseQuipper } from "./quipper.js";

export type { ParseOptions } from "./options.js";
export { parseGraph } from "./graph.js";
export { parseQasm, parseQc, parseQuipper };
export { writeGraph, writeQasm, writeQc, writeQuipper } from "./write.js";
export type { QuipperWriteOptions } from "./write.js";

/** Reads a circuit in OpenQASM, `.qc`, `.tfc` or Quipper ASCII, telling them apart by content. */
export function parseCircuit(text: string, options: ParseOptions = {}): Circuit {
  if (/^\s*Inputs:/.test(text)) return parseQuipper(text, options);
  if (/^\s*OPENQASM\b/m.test(text)) return parseQasm(text, options);
  if (/^\s*(\.[viocl]|BEGIN)\b/m.test(text)) return parseQc(text, options);
  throw new GeoZxError("ParseError", "the format of the circuit is not known");
}
