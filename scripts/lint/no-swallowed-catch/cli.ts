import { resolve } from "node:path"
import { lintFiles, runAsCli, typeScriptUnder } from "../shared/files.ts"
import { findSwallowedCatches } from "./rule.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")

export const isInScope = typeScriptUnder(REPO_ROOT, [["src"], ["scripts"], ["e2e"]], true)

export const run = (args: ReadonlyArray<string>): { readonly output: string; readonly exitCode: number } =>
  lintFiles(
    "no-swallowed-catch",
    args,
    REPO_ROOT,
    isInScope,
    findSwallowedCatches,
    "catchで受けたエラーを捨てない。受けたエラーを使って、扱える種類だけを扱い、それ以外は投げ直すか、理由に含めて返す"
  )

if (import.meta.main) {
  runAsCli(run)
}
