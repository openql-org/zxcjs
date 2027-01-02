# zxcjs

A TypeScript/JavaScript library for ZX-calculus, quantum circuit optimization, and diagrammatic reasoning, powered by GeoZX and WebAssembly.
The computation is done in Rust by [GeoZX](https://github.com/openql-org/geozx), which zxcjs uses through WebAssembly. An ordinary ZX diagram is the zero-dimensional case of a diagram whose vertices have positions.

zxcjs focuses on combining ZX-calculus with geometric tensors: tensors placed in a space, the cost of moving qubits between places, and rewriting that takes this cost into account. Other parts of GeoZX, such as braids, links and categories, are outside its scope.

## Status

**In development.** The API may change in any release before version 1.0.

Available:

- Building and validating diagrams of Z and X spiders, H, identities and boundaries, with parallel edges and self-loops
- Placing vertices in a space of any dimension, and transports between sites
- Exact evaluation of small diagrams to a matrix, including the scalar
- Composition, tensor products and adjoints of diagrams
- Approximate evaluation of diagrams with any phases
- Rewriting: fusion of Z and X spiders, removal of identities, cancellation of H pairs, the Hopf and bialgebra rules for phase 0, and shortening of transports. Each step is checked exactly and recorded.
- Simplifying whole diagrams, or graph-like diagrams step by step with local complementation, pivoting and fusion of phase gadgets
- Extracting circuits from diagrams, and routing CNOTs on a coupling graph
- Optimizing circuits: merging phases, cancelling gates, lowering the number of T gates, and rebuilding circuits from Pauli rotations with fewer CNOTs
- Deciding whether two circuits are equal, or two diagrams in which qubits start and end, and exact amplitudes of circuits
- Finding and checking gflow and Pauli flow, and turning diagrams into measurement patterns
- Pauli webs: the stabilizers and detecting regions of diagrams, and the effect of Pauli errors
- Estimating the transport cost, and moving diagrams between dimensions
- Cut ranks of states whose qubits have positions, and their geometric evaluation
- Lower bounds for the cut ranks of a tensor near a product of shared indices, when one error is divisible by a power of 2 and another is small in size
- Comparing the linear maps and transport costs of two diagrams, and rewriting without raising the cost
- Simplifying diagrams with several sites, finding their flows and extracting circuits, while inputs and outputs keep their sites
- Reading circuits (OpenQASM, `.qc`, `.tfc`, Quipper) and diagrams in JSON, writing them (except `.tfc`), and translating circuits to diagrams

Not available yet:

- From GeoZX: stabilizer simulation, and routing with weighted couplings
- Most of the arithmetic part of tensor geometry, such as spectral functionals and primes other than 2

## Installation

```sh
npm install @zxcjs/zxcjs
```

To build it from the source, see [Development](#development). It runs in Node.js 22 or later and in current browsers, as an ES module. Vite and webpack include the `.wasm` file by themselves; for other bundlers, see the [guide](docs/guide.md#loading-the-wasm-file). A content security policy has to allow `'wasm-unsafe-eval'`.

## Usage

```ts
import { Graph, init } from "@zxcjs/zxcjs";

await init();

const g = new Graph();
const input = g.addVertex({ type: "boundary" });
const t = g.addVertex({ type: "Z", phase: { numerator: 1n, denominator: 4n } });
const output = g.addVertex({ type: "boundary" });
g.addEdge(input, t);
g.addEdge(t, output);
g.setBoundaries({ inputs: [input], outputs: [output] });

g.validate();
const matrix = g.evaluate(); // the 2×2 matrix of the T gate
g.dispose();
```

In dimension 1 and above, every vertex needs a site. Only a transport connects vertices at different sites.

```ts
const placed = new Graph({ dimension: 2 });
const p = placed.addSite([0, 0]);
const q = placed.addSite([1, 0]);
placed.addTransport(
  placed.addVertex({ type: "Z", site: p }),
  placed.addVertex({ type: "Z", site: q }),
);
```

The [guide](docs/guide.md) covers rewriting, reading and optimizing circuits, checking them, measurement patterns, geometry and costs, with the [conventions](docs/guide.md#conventions) for phases, scalars, matrices and errors. [examples](examples/README.md) holds complete programs for Node.js and a page for the browser.

## Development

Requirements: the latest stable Rust, which GeoZX supports, with the `wasm32-unknown-unknown` target, wasm-pack and Node.js 22 or later. Tested with Rust 1.101.0, wasm-pack 0.12.1 and Node.js 22.14 on macOS (arm64) and Linux (x64).

The Rust core is the submodule `geozx`, at the commit of a release of [GeoZX](https://github.com/openql-org/geozx). Clone with `--recurse-submodules`, or run this in an existing clone:

```sh
git submodule update --init
```

`npm run check:geozx` checks the build inputs of the core that Cargo compiles, `geozx` in the root of this repository, against `.github/geozx-source.json`.
To use another release, check out its tag in the submodule. After reviewing the change in the
core, record its build inputs with `node scripts/check-geozx.mjs --record`, and commit the
submodule and the lock together.

`npm run build:wasm` ends with `npm run check:wasm`, which fails if the `.wasm` file holds functions of GeoZX from areas that zxcjs does not use, such as topology. A new area that zxcjs needs is added to the list in `scripts/check-wasm.mjs`.

```sh
npm ci
npm run build         # checks the core lock, then builds WASM and TypeScript; needed first
npm run typecheck
npm run lint
npm run test:rust
npm run test:rust-coverage  # needs `rustup component add llvm-tools`
npm run test:unit     # includes the comparison with calling geozx directly
npm run test:package  # unpacks the package and runs it in Node.js
npm run test:examples # checks and runs the examples and the code of the documents in Node.js
npm run test:e2e      # needs `npx playwright install chromium firefox webkit`
```

To run a single test: `npx vitest run -t "parallel edges"`

Numerical references from an independent simulator are committed in `tests/fixtures` and are
tested without Python. The Python script in `scripts/` that regenerates them states its
requirements. These floating-point comparisons supplement the exact tests.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## License

Apache-2.0
