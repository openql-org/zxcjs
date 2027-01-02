# Examples

Each example is a program for Node.js that prints what it does and checks its results. Build the library in the root of the repository first (see "Development" in [README.md](../README.md)), then run one of them:

```sh
npm run build
node examples/01-first-diagram.js
```

They import `@zxcjs/zxcjs` by its name, so they also work in a project that has the package installed. Copy [format.js](format.js) with them, and set `"type": "module"` in the `package.json` of the project.

## Diagrams

| Example | Shows |
| --- | --- |
| [01-first-diagram.js](01-first-diagram.js) | Building the diagram of a T gate, evaluating it exactly, composing and simplifying it |
| [02-teleportation.js](02-teleportation.js) | Quantum teleportation with qubits that start and end within a circuit, for each outcome |
| [03-rewriting.js](03-rewriting.js) | Finding and applying single rewrites, and the record of each step |

## Circuits

| Example | Shows |
| --- | --- |
| [04-optimizing-circuits.js](04-optimizing-circuits.js) | Lowering the number of T gates and CNOTs, and extracting a circuit from a diagram |
| [05-comparing-circuits.js](05-comparing-circuits.js) | Deciding whether circuits are equal, and single amplitudes on 50 qubits |
| [06-file-formats.js](06-file-formats.js) | Reading and writing circuits and diagrams, and angles that are not exact |
| [12-routing.js](12-routing.js) | Running a circuit where only some pairs of qubits can interact |

## Measurements and errors

| Example | Shows |
| --- | --- |
| [07-measurement-patterns.js](07-measurement-patterns.js) | Turning a circuit into a measurement pattern whose result does not depend on the outcomes |
| [08-detecting-errors.js](08-detecting-errors.js) | Stabilizers, and the errors that a repeated parity measurement detects |

## Geometry

| Example | Shows |
| --- | --- |
| [09-transport-cost.js](09-transport-cost.js) | Placing a diagram in the plane, and rewriting it without raising the cost of its transports |
| [10-several-sites.js](10-several-sites.js) | Moving a computation on qubits at two places to one of them, at a lower cost |
| [11-cut-ranks.js](11-cut-ranks.js) | Entanglement across cuts of states whose qubits have positions, and its integral over all cuts |
| [13-two-errors.js](13-two-errors.js) | An index shared by several points, and a bound for the cut ranks of a tensor near it |

[format.js](format.js) holds the functions with which they print numbers, matrices and circuits.

## In the browser

[browser/index.html](browser/index.html) simplifies a circuit that you type in and draws the diagram. Serve the root of the repository, since browsers do not load modules from files, and open `/examples/browser/`:

```sh
npx vite --port 8080
```
