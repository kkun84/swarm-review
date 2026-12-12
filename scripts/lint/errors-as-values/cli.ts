import { relative, resolve, sep } from "node:path"
import { lintFiles, runAsCli } from "../shared/files.ts"
import { findThrows } from "./rule.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")
const SCOPES = [
  ["src", "core"],
  ["src", "services"]
].map((parts) => parts.join(sep) + sep)

export const isInScope = (file: string): boolean => {
  const path = relative(REPO_ROOT, file)
  return SCOPES.some((scope) => path.startsWith(scope)) && path.endsWith(".ts") && !path.endsWith(".test.ts")
}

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
