import { resolve } from "node:path"
import { lintFiles, runAsCli, typeScriptUnder } from "../shared/files.ts"
import { findThrows } from "./rule.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")

export const isInScope = typeScriptUnder(
  REPO_ROOT,
  [
    ["src", "core"],
    ["src", "services"]
  ],
  false
)

export const run = (args: ReadonlyArray<string>): { readonly output: string; readonly exitCode: number } =>
  lintFiles(
    "errors-as-values",
    args,
    REPO_ROOT,
    isInScope,
    findThrows,
    "src/coreとsrc/servicesでは例外を使わない。失敗は、coreではResultで、servicesでは型付きのエラーで返す。外の関数が投げる例外は、coreではResult.tryで、servicesではEffect.tryで包む"
  )

if (import.meta.main) {
  runAsCli(run)
}
