// pnpm installのprepareで、hkがあればGitのフックを入れる。
//
// hkはnpmでは配布されないので、miseなどで別に入れる(README.mdの「開発」)。
// hkが無い環境では、インストールを止めずに案内だけ出す。
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"

const inGitRepository = existsSync(new URL("../.git", import.meta.url))
const found = spawnSync("hk", ["--version"], { encoding: "utf8", shell: process.platform === "win32" })

if (!inGitRepository || process.env["CI"] === "true") {
  // CIとGitの外ではフックを入れない。
} else if (found.status === 0) {
  const installed = spawnSync("hk", ["install"], { stdio: "inherit", shell: process.platform === "win32" })
  process.exitCode = installed.status ?? 1
} else {
  process.stderr.write(
    "hkが見つからないので、Gitのフックを入れませんでした。`mise install`でhkを入れてから`hk install`を実行してください。\n"
  )
}
