import { defineConfig } from "@playwright/test"
import type { ExtensionKind } from "./e2e/vscode.ts"

export default defineConfig<{ readonly extensionKind: ExtensionKind }>({
  testDir: "e2e",
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/global-setup.ts",
  forbidOnly: process.env["CI"] !== undefined,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 2,
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["github"]],
  use: { trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { extensionKind: "desktop" } },
    { name: "web", use: { extensionKind: "web" } }
  ]
})
