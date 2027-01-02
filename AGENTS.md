# Instructions for AI agents

These instructions are for AI coding agents working in this repository. They
add to [CONTRIBUTING.md](CONTRIBUTING.md), which every change follows; read it
first, and read the whole of a section you rely on rather than parts found by
searching. The person who asked for the work is responsible for it, and these
rules keep that person in control.

## What an agent does not do on its own

Only when the person explicitly asks for it, each time:

- create a remote repository, push to a remote, open or update a pull request,
  or comment on an issue or a pull request;
- merge into `develop/*` or `main`, or commit on those branches;
- create a tag, publish a package (`npm publish`, `cargo publish`) or change the
  version in `package.json` or a `Cargo.toml`;
- rewrite history that has been pushed (`git push --force`, rebasing pushed
  commits);
- change the `geozx` repository, which holds the Rust core, in the submodule or in another
  checkout.

Prepare such steps and show them; the person runs them or tells you to.

## Commits

- Work on `feature/<m.n.p>/<alpha|beta>` (see "Branches and commits" in
  CONTRIBUTING.md).
- Commit messages are in English and state what changed and why.
- A tool is not an author. Do not add `Co-authored-by:`, `Assisted-by:`,
  "Generated with ..." or any other line crediting an AI tool to commit
  messages. How the change was made is disclosed in the pull request (below).

## Pull requests

- The person writes the pull request description. An agent does not draft it, but may
  fix its grammar or translate it, and collects the facts for the "AI disclosure" section.
- The description keeps every heading of `.github/PULL_REQUEST_TEMPLATE.md`, and its
  "AI disclosure" section is filled in as "AI-assisted contributions" in CONTRIBUTING.md
  describes: the tools, a summary of what they were asked to do, the parts of
  the change they produced, how the person reviewed them, and how the change
  was tested.
- Add the `CHANGELOG.md` entry when users can notice the change (see
  "Changelog" in CONTRIBUTING.md).

## Architecture

- Internal logic lives in the `geozx` crate: evaluation, rewriting,
  simplification, circuit extraction and the translation of gates to diagrams.
  zxcjs uses it through the WASM boundary and does not implement its own.
- zxcjs is about ZX-calculus combined with geometric tensors. That `geozx` has a
  feature is not a reason to expose it; braids, links, knot invariants and categories
  are out of scope unless the person asks for them.
- When a change needs logic that `geozx` lacks, request it with an issue in the
  `geozx` repository. Until it exists, zxcjs does not offer the feature: no
  placeholder API and no approximate substitute. An agent drafts the issue; the
  person posts it.
- Input and output of external formats may exist in both projects. `geozx` is
  independent, and neither has to use or match the readers and writers of the
  other.
- `crates/geozx-wasm/` converts arguments and errors and depends on `geozx`, never
  the reverse. A change that breaks the boundary raises `abi_version` there and
  `ABI_VERSION` in `src/backend/runtime.ts` together.
- `src/graph.ts` holds the public `Graph`, a handle to a diagram in WASM memory.
  It checks arguments before they cross the boundary.
- `src/io/` reads and writes files, and builds a `Graph` only through its public API.
  `src/circuit/` holds the list of gates. `src/io/` and `Circuit.toGraph` return the
  scalar that the translation leaves out as `factor`.
- In `crates/geozx-wasm/src/`, each file passes data to one area of `geozx`:
  - `lib.rs`: diagrams, single rewrites and moving diagrams between dimensions;
  - `circuit.rs`: the translation of gates to diagrams;
  - `optimize.rs`: local complementation, pivoting, phase gadgets, extraction from
    diagrams, merging phases between CNOTs, and routing;
  - `analysis.rs`: the simplification strategies and extraction from their results, the
    other optimizations of circuits, the equivalence checks and amplitudes;
  - `flow.rs`: flows, measurement patterns and Pauli webs;
  - `metric.rs`: cut ranks, the two-error bound, the comparison of costs and the hub realization.
- A function that takes options rejects unknown names with `checkOptions` in
  `src/options.ts`, directly or through the helpers in `src/graph.ts`. Add the function
  and its options to `tests/options.test.ts`.
- `src/index.ts` (browser) and `src/node.ts` (Node.js) differ only in how they
  load the `.wasm` file.
- `src/backend/wasm/` and `tests/generated/` are generated; do not edit them. Run
  `npm run build:wasm` after a change in Rust, since the TypeScript tests use its
  output.
- No dependency on an existing ZX-calculus engine, and
  no code copied from one. Do not consult the source of GPL or AGPL tools.

## Correctness and checks

- Expected values come from the mathematical definitions of the generators or
  from calling `geozx` directly (`npm run reference`); never from what zxcjs
  prints. Results of other libraries are at most a cross-check, not the reference.
- Phases, IDs and exact coefficients never pass through `number`. A `bigint`
  outside the range of a fixed-width WASM integer is truncated silently, so it is
  checked first or passed as a decimal string.
- The scalar of a graph, circuit or pattern in `geozx` is `scalar()` times `factor()`; both
  cross the boundary together.
- Parallel edges, self-loops, scalars, boundary order and sites are never dropped
  silently. A geometric site is not a `layout` position.
- Do not state unproved mathematics or numerical estimates as exact results.
- Run the checks of "Checks every change must pass" in CONTRIBUTING.md that the
  change touches, and report their results as they are: a failure, a skipped check or a
  check you could not run is stated, not hidden.
- Do not make a check pass by weakening it: no loosened assertions, no skipped
  tests, no lint suppressions added for that purpose.

## Finding and fixing bugs

1. Reproduce the bug with a test before fixing it. If it cannot be reproduced,
   stop and say so.
2. Fix it where it belongs. A bug in the mathematics is a bug in `geozx`: report
   it with a reproducing case instead of working around it here.
3. Keep the reproducing test, run the checks, and drop a fix that does not work.
4. Report what could not be done: a fix that could not be tested, or a check that
   was not run.

## Code and documents

- Code, comments and documents are in English.
- Comments state facts about the code. They do not describe earlier behavior,
  decisions or their dates; those belong in commit messages and pull requests.
- Do not write numbers that change with the code (test counts, sizes) into
  README.md or other hand-written documents.
- Documents and `src/` do not name other ZX-calculus libraries. Notices of origin, tests
  and CI may name the source of what they use.
- No file refers to local paths such as a home or temporary directory. Do not
  write personal data, such as the e-mail address of the person you work for,
  into a file unless that person asks for it (for example as a contact address).
