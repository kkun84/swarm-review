import { resolve } from "node:path"
import { lintFiles, runAsCli, typeScriptUnder } from "../shared/files.ts"
import { findUnboundCatches } from "./rule.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")

export const isInScope = typeScriptUnder(REPO_ROOT, [["src"], ["scripts"], ["e2e"]], true)

export const run = (args: ReadonlyArray<string>): { readonly output: string; readonly exitCode: number } =>
  lintFiles(
    "require-catch-binding",
    args,
    REPO_ROOT,
    isInScope,
    findUnboundCatches,
    "catchでエラーを受け取り、使う。扱える種類だけを扱い、それ以外は投げ直すか、理由に含めて返す。受けたエラーを使わない時はoxlintのno-unused-varsが止める"
  )

if (import.meta.main) {
  runAsCli(run)
}
