<!--
SPDX-License-Identifier: Apache-2.0
SPDX-FileCopyrightText: Copyright 2027 OpenQL Project
-->

# Guide

How to use zxcjs, by topic. The code blocks form one program: later ones use the variables of earlier ones. [examples](../examples/README.md) holds complete programs.

- [Diagrams](#diagrams)
- [Loading the .wasm file](#loading-the-wasm-file)
- [Rewriting](#rewriting)
- [Circuits and files](#circuits-and-files)
- [Optimizing circuits](#optimizing-circuits)
- [Checking circuits](#checking-circuits)
- [Flows and measurement patterns](#flows-and-measurement-patterns)
- [Geometry](#geometry)
- [Comparing costs](#comparing-costs)
- [Cut ranks](#cut-ranks)
- [Conventions](#conventions)

## Diagrams

```ts
import { Graph, init } from "@zxcjs/zxcjs";

await init(); // loads the .wasm file; needed once, before anything else

const g = new Graph();
const input = g.addVertex({ type: "boundary" });
const t = g.addVertex({ type: "Z", phase: { numerator: 1n, denominator: 4n } });
const output = g.addVertex({ type: "boundary" });
g.addEdge(input, t);
g.addEdge(t, output);
g.setBoundaries({ inputs: [input], outputs: [output] });

g.validate();
const matrix = g.evaluate(); // the 2×2 matrix of the T gate
```

## Loading the .wasm file

`init()` finds the file next to the modules of the package. Some bundlers, such as esbuild, do not copy it. Then copy `@zxcjs/zxcjs/geozx.wasm` to the files that you serve, and give its location:

```js
await init(new URL("./geozx.wasm", import.meta.url));
```

`init` also takes the content of the file, a `Response` or a `WebAssembly.Module`. A location is a URL; in Node.js, it can be a `file:` URL, but not a path.

## Rewriting

`simplify` applies rules until none applies, and returns a record of every step. `rewrite` finds and applies single matches.

```ts
import { rewrite, simplify } from "@zxcjs/zxcjs";

const { steps, stop } = simplify.basic(g); // also: spider, identity, hadamard, transport
for (const step of steps) console.log(step.rule, step.removedVertices, step.semantics);

for (const match of rewrite.findMatches(g, "ZX_Z_FUSION")) {
  console.log(match.vertices);
}
```

- By default, each step compares the linear maps before and after, including the scalar. A diagram that cannot be evaluated exactly gives an error such as `EvaluationLimit`; pass `{ verification: "notRequested" }` to rewrite it without the comparison.
- After an error, the graph is as before the call.
- `stop` is `"stepLimit"` when `maxSteps` ended the run, and `"workLimit"` when `maxWork` did; the steps up to then are kept. After `"workLimit"`, raise `maxWork`: repeating the same call may make no step. The largest value is 4294967295, which a vertex with tens of thousands of edges can use up; `rewrite.findMatches` and `rewrite.apply` do not have this limit. `"noMatch"` means that none of the given rules applies, not that the diagram is the smallest one.

## Circuits and files

```ts
import { Circuit, io } from "@zxcjs/zxcjs";

const circuit = io.parseCircuit(`
  OPENQASM 2.0;
  include "qelib1.inc";
  qreg q[2];
  h q[0];
  cp(pi/2) q[0], q[1];
`);
const { graph: diagram, factor } = circuit.toGraph();

new Circuit(2).add("h", [0]).add("cx", [0, 1]); // the same without a file
```

The linear map of the circuit is `√2^factor.sqrt2Power · exp(iπ · factor.phase)` times that of the diagram. `sqrt2Power` is a `bigint`, like the parts of a phase.
`toGraph({ maxVertices })` limits the vertices allocated during translation, including
boundaries. The default is 2,000,000; exceeding it throws `CircuitLimit`.

| Function | Format |
| --- | --- |
| `io.parseQasm` | OpenQASM 2, and OpenQASM 3 programs that use only registers and gates |
| `io.parseQc` | `.qc` and `.tfc` |
| `io.parseQuipper` | ASCII output of Quipper, with subroutines |
| `io.parseCircuit` | Any of the above, recognized by its content |
| `io.parseGraph` | Diagrams in JSON (`.zxg`, version 2, and the older `.qgraph`) |

`io.writeQasm`, `io.writeQc`, `io.writeQuipper` and `io.writeGraph` (`.zxg`) return the text of a file. A gate or number that the format cannot hold gives `Unsupported`.

- An angle such as `rz(0.3)` is not a rational multiple of π and gives `InexactAngle`. With `{ approximateAngles: true }` it is rounded to a multiple of π / 2^48.
- In OpenQASM 3 the power is `**`, and `tau` is 2π. Integers stay integers there, so `1/2*pi` would be 0; a division of integers with a remainder gives `Unsupported`, and so does `^`. Write `pi/2` or `1.0/2*pi`. A declaration cannot also assign, as in `bit b = measure q;`.
- Measurements, resets and classical control give `Unsupported`. With `{ ignoreFinalMeasurements: true }` measurements at the end are left out.
- Explicit `.c` constants prepare the variables missing from `.i`, in `.v` order,
  in the state 0 or 1. Without `.c`, all variables are inputs unless
  `{ zeroAncillas: true }` prepares those missing from `.i` in the state 0.
- A Quipper file can repeat subroutines more often than can be expanded. `{ subroutine: "S1" }` reads one of them.

## Optimizing circuits

```ts
import { optimize, simplify } from "@zxcjs/zxcjs";

const { circuit: teleported } = optimize.teleport(circuit); // merges distant phases, keeps the other gates
const { circuit: small } = optimize.local(teleported); // cancels and merges neighboring gates
console.log(optimize.basicGates(small).cost); // { gates, cnots, depth }

const reduced = simplify.reduce(diagram, { level: "full" }); // a new diagram; also "interior", "clifford", "thirdOrder"
const { circuit: extracted, scalar, factor: rest } = optimize.extract(reduced.graph);

const { circuit: fewerT } = optimize.reduceT(teleported); // fewer T gates, perhaps more CNOTs
const { circuit: fewerCnots } = optimize.pauliRotations(teleported); // rebuilds the circuit

const merged = optimize.phases(extracted); // merges phases between CNOTs
const routed = optimize.route(merged.circuit, [[0, 1]]); // CNOTs only on the given pairs
console.log(routed.circuit.gates, routed.cnotCountAfter);
```

- The linear map of the diagram is `scalar` times `factor` times that of the extracted circuit. The `factor` that `toGraph` returns is separate from these. `phases` and `route` return a `factor` too, which holds the global phase of gates such as `rz`.
- Extraction fails with `ExtractionStalled` for some diagrams that have a circuit, and the circuit can be larger than the original one.
- The level `thirdOrder` can leave fewer T phases than `full`, but circuits can often not be extracted from its result. `reduceT` works on circuits and always returns one.
- `optimize.basicGates(circuit, { ancillas: 2 })` adds two qubits that start and end in the state 0. With enough of them, `mcx` needs no phases finer than π/4.
- `simplify.graphLike`, `clifford` and `phaseGadgets` change a diagram in place and record each step. `reduce` is much faster on large diagrams, but adds spiders with phase 0 at the inputs and outputs, so a small diagram can grow.
- By default, circuits have at most 64 qubits and 10,000 gates here and in `analysis`; `maxQubits` and `maxGates` change this. Exceeding a limit gives an error such as `ProgramLimit`, whose `limit` names the option to raise.
- The functions that take a circuit translate all gates to `h`, `cx`, and Z and X phases. Qubits can start or end within the circuit, but one that starts again after its end gives `Unsupported`.
- As in rewriting, results are compared exactly by default, which only small diagrams with phases that are multiples of π/4 allow. `{ verification: "notRequested" }` skips the comparison. The sizes of diagrams and circuits have limits of their own, such as `maxVertices` and `maxGates`.

## Checking circuits

```ts
import { analysis, Graph } from "@zxcjs/zxcjs";

analysis.equivalence(circuit, small).type; // "equal", "proportional", "different" or "undecided"
analysis.amplitude(circuit, [0, 0], [1, 1]).value; // the exact entry <11|C|00>

const closed = new Graph(); // a diagram without inputs and outputs is a number
closed.addVertex({ type: "Z" });
analysis.closedValue(closed).value; // 2
```

`equivalence` simplifies one circuit followed by the inverse of the other, which works for many qubits. `undecided` means that neither equality nor a difference was found. `amplitude` and `closedValue` need phases that are multiples of π/4, and their work grows exponentially with the number of T gates left after simplification. `graph.evaluateApproximate()` gives the matrix of a small diagram with any phases in floating point.

`equivalence` and `amplitude` need circuits in which all qubits exist from the start to the end. `graphEquivalence` compares diagrams, in which qubits can also start and end:

```ts
import { analysis, Circuit } from "@zxcjs/zxcjs";

// S on qubit 0, through an ancilla that starts and ends in the state 0
const ancilla = new Circuit(2, { inputs: [0] })
  .add("init", [1]).add("cx", [0, 1]).add("s", [1]).add("cx", [0, 1]).add("term", [1]);
const one = new Circuit(1).add("s", [0]).toGraph();
const other = ancilla.toGraph();
for (const { graph, factor } of [one, other]) graph.multiply(factor); // the whole scalar
analysis.graphEquivalence(one.graph, other.graph).type; // "equal", "proportional", "different" or "undecided"
```

Proportional diagrams also give the exact ratio: the first is `numerator` times `factor` divided by `denominator` times the second. The phases must be multiples of π/4, except those that the simplification removes; otherwise the result is `undecided`. An exceeded limit is an error and not `undecided`. The work grows as for `amplitude`. Both diagrams must have dimension 0; `quantitative.compare` compares small diagrams with sites.

## Flows and measurement patterns

```ts
import { flow, simplify } from "@zxcjs/zxcjs";

simplify.graphLike(diagram);
const search = flow.findGflow(diagram); // or findPauliFlow
if (search.found) console.log(search.flow.layers, search.flow.corrections);

const pattern = flow.extractPattern(diagram);
for (const { qubit, angle, corrections } of pattern.measurements) {
  console.log(qubit, angle, corrections); // corrections follow the outcome 1
}
const branch = pattern.correctedBranch(pattern.measurements.map(() => true));
pattern.dispose();
```

`flow.pauliWebs(diagram)` finds the Pauli operators that a diagram preserves: `stabilizers`, which act on inputs and outputs, and `regions`, which detect errors. `flow.propagate(diagram, [{ edge, axis: "X" }])` tells which regions detect errors, and moves the errors to the inputs and outputs when that is possible.

- `corrections` of a flow holds the correction set of each vertex, and those of a measurement the gates to apply.
- For any outcomes, the commands of a pattern with their corrections give the linear map of the diagram up to `scalar` times `factor`, including the global phase. The diagram that `correctedBranch` returns contains both. `pattern.outputQubits` holds the qubits of the outputs after all commands; `pattern.qubits` is the assignment before the `swap` commands at the end.
- By default, the exact comparison covers the branch in which all outcomes are 0. The others follow from the flow.
- `found: false` means that the diagram has no flow of that kind, not that it has no circuit.
- `findPauliFlow` also takes the measurements XZ, YZ and Z, except next to inputs. Patterns use only those that follow from the phases: XY, X and Y.

## Geometry

```ts
import { geometry, Graph } from "@zxcjs/zxcjs";

const spatial = new Graph({ dimension: 2 });
const hub = spatial.addSite([0, 0]);
const far = spatial.addSite([3, 4]);
const start = spatial.addVertex({ type: "boundary", site: far });
const s = spatial.addVertex({ type: "Z", phase: { numerator: 1n, denominator: 2n }, site: hub });
const end = spatial.addVertex({ type: "boundary", site: far });
spatial.addTransport(start, s);
spatial.addTransport(s, end);
spatial.setBoundaries({ inputs: [start], outputs: [end] });

geometry.wireCost(spatial).value; // 10, the sum of the lengths of the transports
const plain = geometry.forget(spatial); // the ordinary ZX diagram, in dimension 0
const placed = geometry.embedAt(plain, [0, 0]); // all vertices at one site of the plane
const higher = geometry.isometricEmbed(placed, 3); // the same distances in dimension 3
```

In dimension 1 and above, every vertex needs a site. Only a transport connects vertices at different sites. The cost is a floating-point estimate for the given diagram, not the minimum over equivalent ones.

`simplify.graphLike` needs all vertices at one site. `normalizeAt` moves the computation of a diagram with several sites to one of them, and keeps the sites of its inputs and outputs:

```ts
const located = geometry.normalizeAt(spatial, hub);
located.clifford();
located.findGflow(); // or findPauliFlow
const { circuit: atHub, graph: realized } = located.extract(); // realized has the sites of spatial
located.dispose();
```

The linear map stays the same, but the transport cost can increase.

`spectrum.LabelProduct` stands for indices that are shared by points. It gives the ranks across cuts, and bounds those of a tensor near it when one error is divisible by a power of 2 and another is small:

```ts
import { spectrum } from "@zxcjs/zxcjs";

const wire = new spectrum.LabelProduct([{ dimension: 2, points: [0, 1] }], [[0, 0], [3, 4]]);
wire.cutRank([true, false]); // 2
wire.weightedLength(); // 5, the distance times log2(dimension)
// The entries of the tensor and of the divisible error; the rest of the difference is the small error.
const near = wire.twoErrorBound([1n, 8n, 0n, 1n], [0n, -8n, 0n, 0n]);
near.retainedRankRatio; // 1: the rank stays at least 1 times that of the wire
```

- The entries are integers as `bigint`, or exact numbers as in `graph.evaluate().data`, which must be rational.
- The bits in the result are exact. The ratio and the lengths are floating-point estimates, not proven bounds.
- The bound is about cut ranks. It does not bound the cost of writing the tensor as a sum of several networks of wires.

## Comparing costs

```ts
import { quantitative, rewrite } from "@zxcjs/zxcjs";

const { semantics, costs, distance } = quantitative.compare(spatial, realized);
if (semantics.relation === "equal") console.log(costs.delta, distance);

const run = quantitative.run(spatial, rewrite.GEOMETRIC_RULES);
for (const step of run.steps) console.log(step.rewrite.cost.relation, step.costs.after.value);
```

- Linear maps are compared exactly. `relation` is `"unknown"` when a diagram cannot be evaluated, which does not mean that the maps differ.
- `distance` is the increase of the cost, 0 when it does not increase, and `Infinity` for different linear maps.
- `quantitative.apply` and `run` always compare the linear maps, and record why each step does not raise the cost. The tolerance affects only the reported `ordering`.

## Cut ranks

```ts
import { spectrum } from "@zxcjs/zxcjs";

const triangle = [[0, 0], [1, 0], [0.5, Math.sqrt(3) / 2]];
const ghz = spectrum.cssState([[1, 1, 1]], triangle); // |000⟩ + |111⟩
ghz.log2CutRank([true, false, false]); // 1
ghz.estimate().value; // about 1.5, half the perimeter
ghz.dispose();
```

- `spectrum.fromGraph` takes the state and the positions from a diagram without inputs. It accepts graph states and copies of their qubits, including GHZ states; other diagrams give `InvalidGraphState`. `graphState` and `cssState` take a matrix.
- Cut ranks are exact. `estimate` integrates them over cuts by lines or hyperplanes, in floating point, and reports its method. In dimension 2 it takes evenly spaced directions and reports `refinementDifference`; from dimension 3 on it takes random ones and reports `standardError`. Both indicate the error but do not bound it.
- The estimate is not the smallest transport cost of the state, nor a proven bound on it.

## Conventions

- A phase is a rational multiple of π given with `bigint`. A `number` is rejected.
- Scalars and global phases are kept. The scalar of a snapshot is `scalar` times `factor`; the latter is 1 unless the product does not fit in 128-bit integers. A Z spider with phase 0 and no legs is 2.
- Matrix rows are outputs and columns are inputs. The first entry of each boundary list is the most significant bit.
- Matrix entries are the coefficients of `(a0 + a1ω + a2ω² + a3ω³) / 2^exponent`, where ω = exp(iπ/4).
- Only phases that are multiples of π/4 can be evaluated. The cost grows exponentially with the number of edges, and exceeding a limit gives `EvaluationLimit`.
- Coordinates are 64-bit floating-point numbers, not exact real numbers.
- Errors of the library are `GeoZxError`; `code` tells their kind. A misspelled name of an option gives `InvalidArgument`. An argument that does not have its declared type, such as `null` for an object, can give a `TypeError`, and `init` passes on errors of loading the file.
- `a.compose(b)` applies `b` first, like the matrix product.
- Free a graph with `dispose()` when it is no longer needed.
