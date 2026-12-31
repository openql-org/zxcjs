// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// Installs the packed package as a user would, builds an application with it, and serves both.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer as createViteServer } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const repository = fileURLToPath(new URL("../..", import.meta.url));
const site = join(repository, "target/e2e");
const installed = join(site, "node_modules/@zxcjs/zxcjs");

rmSync(site, { recursive: true, force: true });
mkdirSync(installed, { recursive: true });
// Without it, the name of the package would mean the one in the repository around this folder.
writeFileSync(join(site, "package.json"), '{ "name": "user", "private": true, "type": "module" }\n');
const report = execFileSync("npm", ["pack", "--json", "--pack-destination", site], {
  cwd: repository,
  encoding: "utf8",
});
const [{ filename }] = JSON.parse(report);
execFileSync("tar", ["-xzf", join(site, filename), "-C", installed, "--strip-components=1"]);
cpSync(join(repository, "examples"), join(site, "examples"), { recursive: true });
cpSync(join(here, "pages"), join(site, "pages"), { recursive: true });
cpSync(join(here, "app"), join(site, "app"), { recursive: true });

const app = { root: join(site, "app"), configFile: false, logLevel: "warn", worker: { format: "es" } };
await build({ ...app, base: "./", build: { target: "es2022" } });
const development = await createViteServer({
  ...app,
  cacheDir: join(site, "vite"),
  server: { host: "127.0.0.1", port: 4174, strictPort: true, fs: { allow: [site] } },
});
await development.listen();

const types = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
};
const server = createServer(async (request, response) => {
  const path = normalize(new URL(request.url ?? "/", "http://localhost").pathname);
  if (path === "/ready") return void response.end("ready");
  // The page of the examples loads the package from `dist`, as in the repository.
  const packaged = /^\/(dist|plain)\//.exec(path);
  const file = packaged ? join(installed, "dist", path.slice(packaged[0].length)) : join(site, path);
  try {
    const content = await readFile(file.endsWith("/") ? join(file, "index.html") : file);
    // Below /plain/, files have the type that a server without configuration sends.
    const type = packaged?.[1] === "plain" ? undefined : types[extname(file.replace(/\/$/, "/index.html"))];
    response.setHeader("content-type", type ?? "application/octet-stream").end(content);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(4173, "127.0.0.1");
