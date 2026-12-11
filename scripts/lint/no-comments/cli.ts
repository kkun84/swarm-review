import { relative, resolve, sep } from "node:path"
import { lintFiles, runAsCli } from "../shared/files.ts"
import { findComments, isScriptFile } from "./rule.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")
const BUNDLED_SKILL_SCRIPTS = ["skills", "swarm-review", "scripts"].join(sep) + sep

export const isHandWrittenScript = (file: string): boolean =>
  isScriptFile(file) && !relative(REPO_ROOT, file).startsWith(BUNDLED_SKILL_SCRIPTS)

export const run = (args: ReadonlyArray<string>): { readonly output: string; readonly exitCode: number } =>
  lintFiles(
    "no-comments",
    args,
    REPO_ROOT,
    isHandWrittenScript,
    findComments,
    "TypeScriptとJavaScriptにはコメントを書かない(JSDocとテストも含む)。コメントで補いたくなった情報は、名前、型、関数とモジュールの分け方、テストで表す"
  )

if (import.meta.main) {
  runAsCli(run)
}
