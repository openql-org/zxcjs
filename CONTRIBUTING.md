# Contributing to zxcjs

zxcjs is a TypeScript library for the ZX-calculus on top of the GeoZX Rust core.
These rules hold for every change, whether it is written by a person or an agent.

Everyone taking part in the project follows the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Checks every change must pass

The requirements are listed under "Development" in [README.md](README.md).

```sh
npm run build         # WASM and TypeScript; the checks below use its output
npm run typecheck     # tsc, no errors
npm run lint          # oxlint, cargo fmt and cargo clippy, no warnings
npm run test:rust     # tests of the WASM boundary
npm run test:rust-coverage  # the same tests, with their coverage
npm run test:unit     # TypeScript tests, with the comparison with geozx and the coverage
npm run test:package  # the packed files, run in Node.js
npm run test:examples # the examples and the code of README.md and docs/guide.md: types, and a run in Node.js
npm run test:e2e      # the packed files in Chromium, Firefox and WebKit, and in a Vite application
```

`npm run test:unit` fails unless the tests reach every statement, branch and function in
`src/`, apart from the generated `src/backend/wasm/`. `npm run test:rust-coverage` does the same for every
line and function of `crates/geozx-wasm/`; `geozx` checks its own code. Do not exclude code to pass them: test the
code, or remove it if nothing can reach it. Coverage only tells that code ran, so a test also
checks the result.

`npm run test:unit` skips `tests/corpus.test.ts`, which needs a collection of circuit
files. They are not part of this repository, since they come from several sources.
A change in `src/circuit/` or `src/io/` also runs `npm run test:corpus`; the first lines
of the test tell where it finds the files.

A change of the public API also updates `docs/guide.md`, and the examples in `examples/`
that it affects. `npm run test:examples` finds code there that no longer runs, but not text
that is out of date.

## Expected values

Expected values in tests come from the mathematical definitions of the
generators or from calling `geozx` directly (`npm run reference`), never from
copying what zxcjs currently prints. For
circuits, `tests/simulate.ts` holds the definitions of the gates as matrices.
Committed numerical matrices from an independent simulator additionally check gate
conventions, qubit order and global phase. A Python script in `scripts/` with pinned
requirements regenerates them; they supplement rather than replace exact checks against
geozx and the generator definitions.

## Branches and commits

- Work happens on `feature/<m.n.p>/<alpha|beta>` and is merged into
  `develop/<m.n>.x`, then into `main`. Nothing is committed directly to
  `develop/*` or `main`.
- A feature branch is squash-merged into `develop/<m.n>.x`: its commits become
  one commit whose message summarizes the whole change (for several separate
  changes, the message of each under its own heading). `develop/<m.n>.x` is
  merged into `main` through a pull request with a merge commit (not squashed
  or rebased), so that `main` keeps the history of `develop/<m.n>.x` and the
  next pull request shows only the new changes. Releases are tagged on that
  merge commit.
- Commit messages are in English and state what changed and why.
- Every commit author has an entry `Name <email>` in `.mailmap`, with the name
  and address to be listed in `AUTHORS`. A first contribution adds its
  author's line, as the header of `.mailmap` describes; commits under another
  name or address are mapped to that entry there. `node scripts/authors.mjs`
  checks this (and sorts the entries), and so does CI. Do not edit `AUTHORS`:
  it is regenerated at a release.

## License headers

Every TypeScript, JavaScript and Rust source file starts with

```
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project
```

and every Markdown file under `docs/` with

```
<!--
SPDX-License-Identifier: Apache-2.0
SPDX-FileCopyrightText: Copyright 2027 OpenQL Project
-->
```

Other documents have no header. A file taken from another project keeps its own
notice instead.

## Changelog

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
A change that users can notice adds an entry under `## [Unreleased]` in the same
pull request. Internal changes (tests, tools, refactoring) are not listed.

A release renames `## [Unreleased]` to `## [<version>] - <YYYY-MM-DD>`, with the
date it is published, adds an empty `## [Unreleased]` above it, sets that version
in `package.json`, `package-lock.json`, `crates/geozx-wasm/Cargo.toml` and
`Cargo.lock`, and regenerates `AUTHORS`
(`node scripts/authors.mjs --update-authors`; CI fails on a `v*` tag whose
`AUTHORS` is stale). These changes reach `main` in the release pull request; the
merge commit on `main` is tagged `v<version>` and published.

The first publication on npm, whether a release or a candidate, also removes
`"private": true` from `package.json`, without which npm refuses to publish, and
the statements in `README.md` that the package is not published.

A release candidate has the version `<m.n.p>-rc.<n>`. It is tagged `v<version>` on
its commit of `develop/<m.n>.x` and published under the npm dist-tag `next`. Its
changes stay under `## [Unreleased]`. A fix found in it goes into
`develop/<m.n>.x` and the next candidate.

## AI-assisted contributions

These rules apply when a meaningful part of a change, its pull request
description or its review comments was produced by a tool rather than written by
the person submitting it. "Tool" includes generative AI, such as large language
models and coding agents, and generators such as code-rewriting scripts.

They do not apply to trivial or mechanical help: spelling and grammar fixes,
identifier completion and boilerplate, purely mechanical renaming, and
formatting. If in doubt, assume they apply.

- **Responsibility.** A person submits every change and is responsible for all
  of it. The submitter is responsible for reviewing what a tool produced, by
  reading it or through tests and checks that cover it, and says in the
  disclosure how it was reviewed. The submitter checks that it can be released
  under the project's license (see Copyright below), and must understand the
  change and be able to explain and defend it in review. Do not
  submit what you cannot explain; maintainers may close such a change without a
  detailed review.
- **Authorship.** A tool is not an author. Commits are authored by the person
  who submits them, and do not name a tool as author or co-author
  (`Co-authored-by:`) or carry other trailers or footers crediting it.
- **Disclosure (required).** Describe how the change was made in the "AI
  disclosure" section of the pull request description, not in the commit
  messages:
  - which tools were used;
  - what they were asked to do: the prompts, or for a longer session a summary
    of them and of the help the tools gave;
  - which parts of the change (files, functions, tests, text) they produced;
  - how the submitter reviewed those parts (read, or covered by which tests,
    checks and reports);
  - how the change was tested, and which tools were used for testing;
  - if a tool found the problem the change fixes, say so.

  Write "None" when the rules do not apply. A pull request without the
  disclosure is not reviewed until it is added.
- **Review.** Maintainers may treat a tool-assisted change like any other, ask
  for more tests or a fuller explanation, review it with extra scrutiny or at a
  lower priority, or decline it. The more of a change was generated, the more
  scrutiny to expect.
- **Correctness.** A tool is not a source of expected values (see
  [Expected values](#expected-values)) or of mathematical claims, and
  tool-produced code meets every rule in this document.
- **Copyright.** zxcjs is released under the Apache License 2.0. You must own the
  copyright of what you submit, or it must come under a license compatible with
  it, with its notice included. Code is not copied from existing ZX-calculus
  engines. Checking that tool-produced code does not copy code under other terms
  is your responsibility; a change whose origin is in doubt is not merged.
- **Communication.** Write issues, pull request descriptions and review comments
  yourself. A tool may translate or fix the grammar of what you wrote; say so in
  the disclosure when it translated.

The maintainers develop zxcjs with AI coding agents as well, and the same rules
apply to their changes.

AI coding agents working in the repository also follow [AGENTS.md](AGENTS.md).
