import { extname, resolve } from "node:path"
import { lintFiles, runAsCli } from "../shared/files.ts"
import { findSuppressions, isSupportedSuppressionFile } from "./rule.ts"

const REPO_ROOT = resolve(import.meta.dirname, "../../..")

export const run = (args: ReadonlyArray<string>): { readonly output: string; readonly exitCode: number } =>
  lintFiles(
    "no-suppress",
    args,
    REPO_ROOT,
    isSupportedSuppressionFile,
    (file, content) => findSuppressions(content, extname(file).toLowerCase()),
    "警告は抑止コメントで黙らせず、コードを直す。規則に掛かる名前を、角括弧のアクセスなど別の書き方で避けない。警告が誤りだと考えるなら、設定を変える理由をdocs/lint-history.mdに書いてから設定を直す"
  )

if (import.meta.main) {
  runAsCli(run)
}
