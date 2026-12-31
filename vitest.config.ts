// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Leaves out the tests of the geozx submodule.
    include: ["tests/**/*.test.{ts,mjs}"],
    // Some tests take seconds, and longer on slow or busy machines.
    testTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/backend/wasm/**"],
      reporter: [["text", { skipFull: true }]],
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
