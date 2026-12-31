// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { defineConfig, devices } from "@playwright/test";

/** Serves the unpacked package, the examples and the built application. */
export const SITE = "http://127.0.0.1:4173";
/** The development server of Vite for the same application. */
export const DEVELOPMENT = "http://127.0.0.1:4174";

export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  outputDir: "../../target/e2e-results",
  fullyParallel: true,
  forbidOnly: true,
  reporter: "list",
  use: { baseURL: SITE },
  webServer: { command: "node server.mjs", url: `${SITE}/ready`, timeout: 60_000, stdout: "pipe" },
  projects: [
    { name: "chromium", use: devices["Desktop Chrome"] },
    { name: "firefox", use: devices["Desktop Firefox"] },
    { name: "webkit", use: devices["Desktop Safari"] },
  ],
});
