// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Places a diagram in the plane, and rewrites it without ever raising the cost of its transports.
import assert from "node:assert/strict";
import { geometry, Graph, init, quantitative, rewrite } from "@zxcjs/zxcjs";

await init();

// A qubit goes from the site a to the site b by way of c, where nothing happens to it.
const g = new Graph({ dimension: 2 });
const a = g.addSite([0, 0]);
const b = g.addSite([4, 0]);
const c = g.addSite([4, 3]);
const input = g.addVertex({ type: "boundary", site: a });
const idle = g.addVertex({ type: "identity", site: c });
const output = g.addVertex({ type: "boundary", site: b });
g.addTransport(input, idle);
g.addTransport(idle, output);
g.setBoundaries({ inputs: [input], outputs: [output] });

const before = g.clone();
console.log("cost by way of c:", geometry.wireCost(g).value); // 5 + 3
assert.equal(geometry.wireCost(g).value, 8);

const { steps } = quantitative.run(g, rewrite.GEOMETRIC_RULES);
for (const { rewrite: step, costs } of steps) {
  console.log(`${step.rule}: ${costs.before.value} -> ${costs.after.value}, because of`, step.cost.relation);
}
assert.equal(geometry.wireCost(g).value, 4);

// The linear map is the same, and the cost did not increase.
const { semantics, costs, distance } = quantitative.compare(before, g);
console.log(`linear maps: ${semantics.relation}, change of the cost: ${costs.delta}, distance: ${distance}`);
assert.deepEqual([semantics.relation, distance], ["equal", 0]);

// In the other direction the distance is the increase.
assert.equal(quantitative.compare(g, before).distance, 4);

// A gate can move, too: a spider joined to three qubits at a is better placed there.
const star = new Graph({ dimension: 2 });
const [here, there] = [star.addSite([0, 0]), star.addSite([0, 2])];
const legs = star.addVertices(Array.from({ length: 3 }, () => ({ type: "boundary", site: here })));
const hub = star.addVertex({ type: "Z", site: there });
for (const leg of legs) star.addTransport(leg, hub);
star.setBoundaries({ inputs: [], outputs: legs });
console.log("star:", geometry.wireCost(star).value);
quantitative.run(star, rewrite.GEOMETRIC_RULES);
console.log("star after moving its center:", geometry.wireCost(star).value);
assert.equal(geometry.wireCost(star).value, 0);

for (const graph of [g, before, star]) graph.dispose();
