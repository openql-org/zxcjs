# Changelog

All notable changes to `@zxcjs/zxcjs` are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While the version is 0.x, any release may change the public API.

## [Unreleased]

## [0.0.2] - 2027-01-03

### Added

- `spectrum.LabelProduct`, for products of indices that are shared by points: their cut ranks,
  their weighted length, and a bound for the cut ranks of a tensor that differs from the product
  by a part divisible by a power of 2 and a part that is small in size.
- `MeasurementPattern.outputQubits`, the qubits that hold the outputs after all commands.
- `**` and `tau` in the angles of OpenQASM 3, and exact powers with negative exponents, such as
  `pi*2^-1` in OpenQASM 2.
- `analysis.graphEquivalence`, which compares diagrams in which qubits start and end, without
  computing their matrices, and returns the exact ratio of proportional ones.
- `GeoZxError.limit`, the option whose limit was exceeded, such as `maxWork`. The message names it
  too.

### Changed

- The package contains GeoZX 0.0.2.
- `simplify.reduce` adds fewer spiders at the inputs and outputs.

### Fixed

- `^` in the angles of OpenQASM 3 was read as the power. There it is another operation, and now
  gives `Unsupported`.
- A division of integers in the angles of OpenQASM 3, such as `1/2*pi`, was read as a fraction.
  There the remainder is dropped, and a division with a remainder now gives `Unsupported`. Write
  `1.0/2*pi` or `pi/2`. Files in OpenQASM 2 are read as before.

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
