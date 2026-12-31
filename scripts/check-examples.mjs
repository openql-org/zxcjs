// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Checks the types of the examples and of the code in the documents against the built
// declarations, and runs them in Node.js. The examples check their own results.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));

/** Writes the code blocks of a document as one program, with each name imported once. */
function program(document, file) {
  const names = new Set();
  const blocks = [...readFileSync(document, "utf8").matchAll(/^```ts\n(.*?)^```$/gms)].map(([, code]) =>
    code.replace(/^import \{(.*?)\} from "@zxcjs\/zxcjs";\n/gm, (_, list) => {
      for (const name of list.split(",")) names.add(name.trim());
      return "";
    }),
  );
  if (blocks.length === 0) throw new Error(`no code in ${document}`);
  const imports = `import { ${[...names].join(", ")} } from "@zxcjs/zxcjs";\n`;
  writeFileSync(file, `${imports}${blocks.join("")}console.log("done");\n`);
}

mkdirSync("target/documents", { recursive: true });
const documents = ["README.md", "docs/guide.md"].map((document, i) => {
  const file = `target/documents/${i}.js`;
  program(document, file);
  return { name: document, file };
});
const settings = {
  extends: "../../examples/tsconfig.json",
  // The blocks show results without using them.
  compilerOptions: { noUnusedLocals: false },
  include: ["*.js"],
};
writeFileSync("target/documents/tsconfig.json", JSON.stringify(settings));
for (const project of ["examples", "target/documents"]) {
  execFileSync("node_modules/.bin/tsc", ["-p", project], { stdio: "inherit" });
}

const names = readdirSync("examples").filter((name) => /^\d.*\.js$/.test(name));
const guide = readFileSync("examples/README.md", "utf8");
const missing = names.filter((name) => !guide.includes(`(${name})`));
if (missing.length > 0) throw new Error(`not in examples/README.md: ${missing.join(", ")}`);

const run = promisify(execFile);
const failed = [];
await Promise.all(
  [...names.map((name) => ({ name, file: `examples/${name}` })), ...documents].map(async ({ name, file }) => {
    try {
      const { stdout } = await run("node", [file], { timeout: 60_000 });
      if (stdout === "") throw new Error("no output");
    } catch (error) {
      failed.push(name);
      console.error(`${name}: ${error.stderr || error.message}`);
    }
  }),
);
if (names.length === 0 || failed.length > 0) {
  console.error(`error: examples that failed: ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`examples ok: ${names.length}, documents ok: ${documents.length}`);
