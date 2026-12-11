import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"

const inGitRepository = existsSync(new URL("../.git", import.meta.url))

if (inGitRepository && process.env["CI"] !== "true") {
  const installed = spawnSync("lefthook", ["install"], { stdio: "inherit", shell: process.platform === "win32" })
  process.exitCode = installed.status ?? 1
}
