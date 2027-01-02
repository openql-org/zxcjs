// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Checks by the names of its functions that the .wasm file holds no parts of geozx that
// zxcjs does not use, such as topology. Usage: node scripts/check-wasm.mjs [file]
import { readFileSync } from "node:fs";

const ALLOWED = new Set(["algebra", "arithmetic_tensor", "circuits", "error", "metric", "semantics", "zx"]);
/** Modules of the allowed parts that only serve the others. */
const EXCLUDED = new Set([
  "algebra::free_group", "algebra::laurent", "algebra::presentation", "algebra::ring",
]);
/** Single functions of other parts: the entries of a tensor pass the boundary in this type. */
const ALLOWED_FUNCTIONS = [/^<geozx(?:\[[0-9a-f]+\])?::tensor_network::Tensor<[^<>]*>>::new$/];

/** The function names in the "name" section. */
function functionNames(bytes) {
  const [section] = WebAssembly.Module.customSections(new WebAssembly.Module(bytes), "name");
  if (section === undefined) throw new Error("the .wasm file has no function names to check");
  const data = Buffer.from(section);
  let at = 0;
  const integer = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = data[at++];
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
  };
  const names = [];
  while (at < data.length) {
    const kind = data[at++];
    const size = integer();
    const end = at + size;
    if (kind === 1) {
      for (let count = integer(); count > 0; count -= 1) {
        integer(); // the index of the function
        const length = integer();
        names.push(data.toString("utf8", at, at + length));
        at += length;
      }
    }
    at = end;
  }
  return names;
}

const file = process.argv[2] ?? new URL("../src/backend/wasm/geozx_wasm_bg.wasm", import.meta.url);
// Functions that geozx defines: `geozx::a::b::f`, `<geozx::a::T>::f` or `<geozx::a::T as Trait>::f`.
// Generic functions of the standard library are left out: the linker merges equal ones, and
// the remaining name can mention a type that is not used.
const OWN = /^[<&]*(?:mut )?geozx(?:\[[0-9a-f]+\])?::(\w+)(?:::(\w+))?/;
const own = functionNames(readFileSync(file)).flatMap((name) => {
  const match = OWN.exec(name);
  return match ? [{ name, part: match[1], module: `${match[1]}::${match[2]}` }] : [];
});
if (own.length === 0) throw new Error("found no functions of geozx; the form of the names may have changed");
const unexpected = own.filter(({ name, part, module }) =>
  (!ALLOWED.has(part) || EXCLUDED.has(module)) && !ALLOWED_FUNCTIONS.some((f) => f.test(name)));
if (unexpected.length > 0) {
  const list = unexpected.map(({ name }) => `  ${name}`).join("\n");
  throw new Error(`the .wasm file holds parts of geozx that zxcjs does not use:\n${list}`);
}
console.log(`wasm ok: ${own.length} functions of geozx, all from the expected parts`);
