// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Prints exact numbers, matrices and circuits. The other examples use these functions.

const POWERS = ["", "ω", "ω²", "ω³"];

/** An exact scalar as text, where ω = exp(iπ/4), so that ω² = i. */
export function scalarText({ coefficients, exponent }) {
  const terms = coefficients.flatMap((a, k) => {
    if (a === 0n) return [];
    const size = a < 0n ? -a : a;
    const factor = k > 0 && size === 1n ? POWERS[k] : `${size}${POWERS[k]}`;
    return [`${a < 0n ? "-" : "+"}${factor}`];
  });
  const sum = terms.join("").replace(/^\+/, "") || "0";
  if (exponent === 0) return sum;
  return `${terms.length > 1 ? `(${sum})` : sum}/${2n ** BigInt(exponent)}`;
}

/** A matrix as text, one row per line. */
export function matrixText({ rows, columns, data }) {
  const cells = data.map(scalarText);
  const width = Math.max(...cells.map((cell) => cell.length));
  const row = (r) => cells.slice(r * columns, (r + 1) * columns);
  return Array.from({ length: rows }, (_, r) =>
    `  ${row(r).map((cell) => cell.padStart(width)).join("  ")}`,
  ).join("\n");
}

/** A phase as a multiple of π. */
export const phaseText = ({ numerator, denominator }) =>
  denominator === 1n ? `${numerator}π` : `${numerator}π/${denominator}`;

/** The gates of a circuit in one line. */
export const circuitText = (circuit) =>
  circuit.gates
    .map(({ name, qubits, angles }) => {
      const angle = angles.length > 0 ? `(${angles.map(phaseText).join(", ")})` : "";
      return `${name}${angle} ${qubits.join(",")}`;
    })
    .join("; ");
