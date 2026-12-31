// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { analysis, Circuit, init, optimize } from "@zxcjs/zxcjs";

/** Merges the two T gates of a circuit, and compares the circuits. */
export async function compute() {
  await init();
  const circuit = new Circuit(2).add("t", [0]).add("cx", [0, 1]).add("t", [0]);
  const { circuit: merged, factor } = optimize.teleport(circuit);
  const { tCount } = optimize.basicGates(merged);
  return { tCount, relation: analysis.equivalence(circuit, merged).type, power: factor.sqrt2Power };
}
