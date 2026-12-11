import { extname, resolve } from "node:path"
import { lintFiles, runAsCli } from "../shared/files.ts"
import { findSuppressions, isSupportedSuppressionFile } from "./rule.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")

export const run = (args: ReadonlyArray<string>): { readonly output: string; readonly exitCode: number } =>
  lintFiles("no-suppress", args, REPO_ROOT, isSupportedSuppressionFile, (file, content) =>
    findSuppressions(content, extname(file).toLowerCase())
  )

if (import.meta.main) {
  runAsCli(run)
}
