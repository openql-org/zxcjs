// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { compute } from "./compute.js";

const show = (id, value) => {
  const text = (_, x) => (typeof x === "bigint" ? `${x}n` : x);
  document.getElementById(id).textContent = JSON.stringify(value, text);
};

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
worker.addEventListener("message", ({ data }) => show("worker", data));
worker.addEventListener("error", ({ message }) => show("worker", `error: ${message}`));
compute().then(
  (result) => show("page", result),
  (error) => show("page", String(error)),
);
