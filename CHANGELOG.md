# Changelog

All notable changes to `@zxcjs/zxcjs` are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While the version is 0.x, any release may change the public API.

## [Unreleased]

## [0.0.1] - 2027-01-01

### Added

The first version of the TypeScript library for ZX diagrams, backed by GeoZX through
WebAssembly.

Diagrams:

- `Graph`, for building and validating diagrams, composing them, and evaluating them to a
  matrix, exactly or in floating point. Scalars are kept.
- `rewrite`, for finding and applying single rewrites, including local complementation,
  pivoting, and rules for transports between sites. Each step is checked exactly by default
  and recorded.
- `simplify`, for simplifying whole diagrams, step by step in place or with `simplify.reduce`
  to a new diagram.

Circuits:

- `Circuit` and `io`, for building circuits, translating them to diagrams, and reading and
  writing files: OpenQASM 2, `.qc`, `.tfc` (reading only), Quipper, and diagrams in JSON.
  OpenQASM 3 programs can be read if they use only registers and gates.
- `optimize`, for lowering the number of gates, T gates and CNOTs, extracting circuits from
  diagrams, and routing circuits on undirected or directed couplings.
- `analysis`, for comparing circuits, with the result "undecided" when neither equality nor a
  difference is found, and for exact amplitudes of circuits and values of closed diagrams.

Measurements and errors:

- `flow`, for finding and checking gflow and Pauli flow, turning diagrams into measurement
  patterns, and finding the stabilizers and detecting regions of diagrams and the effect of
  Pauli errors.

Geometry:

- `geometry`, for the transport cost of diagrams whose vertices have positions, moving them
  between dimensions, and simplifying diagrams with several sites.
- `quantitative`, for comparing the linear maps and transport costs of diagrams, and for
  rewriting without raising the cost.
- `spectrum`, for the cut ranks of graph and CSS states whose qubits have positions, and
  their geometric evaluation.

General:

- `GeoZxError`, whose `code` tells what went wrong.
- Limits on the size of files, circuits and diagrams, and on the work of long calculations.
- Support for Node.js and browsers, with a guide and examples.
