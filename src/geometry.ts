// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { access, floats, type Graph, u32 } from "./graph.js";
import type { WireCost } from "./types.js";

export { type LocatedCircuit, LocatedDiagram, normalizeAt } from "./located.js";

/**
 * Estimates the realization cost of a diagram: the sum of the Euclidean lengths of its
 * transports, each parallel one counted. It is not the minimum over equivalent diagrams.
 */
export function wireCost(graph: Graph): WireCost {
  const [value, transportCount] = access.call(graph, (g) => g.wireCost()) as unknown as [
    number,
    number,
  ];
  return { value, transportCount };
}

/**
 * Returns the ordinary ZX diagram in dimension 0: every vertex moves to the standard site and
 * transports become plain edges. Vertex and edge IDs, the boundary order and the scalar are
 * kept; sites and their coordinates are lost.
 */
export function forget(graph: Graph): Graph {
  return access.derive(graph, (g) => g.forgetGeometry());
}

/**
 * Returns an ordinary diagram (dimension 0, without transports) placed at one site of a new
 * space, whose dimension is the number of coordinates. Vertex and edge IDs are kept.
 */
export function embedAt(graph: Graph, coordinates: readonly number[]): Graph {
  const values = floats(coordinates, "coordinate");
  return access.derive(graph, (g) => g.embedAt(values));
}

/**
 * Returns the diagram in a space of the same or a higher dimension, with zeros appended to the
 * coordinates. Distances and all IDs are kept.
 */
export function isometricEmbed(graph: Graph, dimension: number): Graph {
  const value = u32(dimension, "dimension");
  return access.derive(graph, (g) => g.isometricEmbed(value));
}
