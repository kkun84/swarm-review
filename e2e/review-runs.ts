// E2Eの準備。スキルの書き出しスクリプトで本物の実行ディレクトリを作り、
// ワークスペースに置くファイルとして返す。スクリプトはpnpm buildが作る。
import { execFileSync } from "node:child_process"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { writeFiles } from "./vscode.ts"

const script = resolve(import.meta.dirname, "../skills/swarm-review/scripts/swarm-review.mjs")

/** beginの出力から実行ディレクトリを読む。 */
const runDirectoryOf = (output: string): string => {
  const parsed: unknown = JSON.parse(output)
  const directory = typeof parsed === "object" && parsed !== null && "runDirectory" in parsed ? parsed.runDirectory : undefined
  if (typeof directory !== "string") {
    throw new TypeError(`beginが実行ディレクトリを返しませんでした: ${output}`)
  }
  return directory
}

/** フォルダの中のファイルを、OSの絶対パスで再帰的に列挙する。 */
const listFiles = async (folder: string): Promise<ReadonlyArray<string>> => {
  const entries = await readdir(folder, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? listFiles(join(folder, entry.name)) : Promise.resolve([join(folder, entry.name)])))
  )
  return nested.flat()
}

export interface ReviewInput {
  readonly files: Readonly<Record<string, string>>
  /** beginの引数(`--kind`以降)。 */
  readonly begin: ReadonlyArray<string>
  /** 観点のIDから、その観点の指摘の配列。 */
  readonly findings: Readonly<Record<string, ReadonlyArray<unknown>>>
}

/** 一時的なワークスペースでレビューを始めて終え、できたファイルを全部返す。 */
export const reviewedWorkspace = async (input: ReviewInput): Promise<Readonly<Record<string, string>>> => {
  const root = await mkdtemp(join(tmpdir(), "e2e-run-"))
  try {
    await writeFiles(root, input.files)
    const run = (args: ReadonlyArray<string>): string => execFileSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" })
    const runDirectory = runDirectoryOf(run(["begin", ...input.begin]))
    await writeFiles(
      root,
      Object.fromEntries(
        Object.entries(input.findings).map(([criterion, findings]) => [
          `${runDirectory}/.work/findings/${criterion.replaceAll("/", "__")}.json`,
          JSON.stringify({ criterion, findings })
        ])
      )
    )
    run(["finish", runDirectory])
    const paths = await listFiles(root)
    return Object.fromEntries(
      await Promise.all(paths.map(async (path) => [relative(root, path).replaceAll("\\", "/"), await readFile(path, "utf8")] as const))
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
