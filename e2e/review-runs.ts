import { execFileSync } from "node:child_process"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { writeFiles } from "./vscode.ts"

const script = resolve(import.meta.dirname, "../skills/swarm-review/scripts/swarm-review.mjs")

interface Begun {
  readonly runDirectory: string
  readonly findingsFiles: ReadonlyMap<string, string>
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null

const findingsFileOf = (criterion: unknown): readonly [string, string] => {
  if (isRecord(criterion) && typeof criterion["id"] === "string" && typeof criterion["findings"] === "string") {
    return [criterion["id"], criterion["findings"]]
  }
  throw new TypeError(`beginの観点の形が違います: ${JSON.stringify(criterion)}`)
}

const begunOf = (output: string): Begun => {
  const parsed: unknown = JSON.parse(output)
  if (!isRecord(parsed) || typeof parsed["runDirectory"] !== "string" || !Array.isArray(parsed["criteria"])) {
    throw new TypeError(`beginが実行ディレクトリと観点を返しませんでした: ${output}`)
  }
  const criteria: ReadonlyArray<unknown> = parsed["criteria"]
  return { runDirectory: parsed["runDirectory"], findingsFiles: new Map(criteria.map((criterion) => findingsFileOf(criterion))) }
}

const findingsFile = (begun: Begun, criterion: string): string => {
  const file = begun.findingsFiles.get(criterion)
  if (file === undefined) {
    throw new TypeError(`beginが観点${criterion}を返しませんでした`)
  }
  return file
}

const listFiles = async (folder: string): Promise<ReadonlyArray<string>> => {
  const entries = await readdir(folder, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? listFiles(join(folder, entry.name)) : Promise.resolve([join(folder, entry.name)])))
  )
  return nested.flat()
}

export interface ReviewInput {
  readonly files: Readonly<Record<string, string>>
  readonly begin: ReadonlyArray<string>
  readonly findings: Readonly<Record<string, ReadonlyArray<unknown>>>
  readonly diff?: unknown
}

export const reviewedWorkspace = async (input: ReviewInput): Promise<Readonly<Record<string, string>>> => {
  const root = await mkdtemp(join(tmpdir(), "e2e-run-"))
  try {
    await writeFiles(root, input.files)
    const run = (args: ReadonlyArray<string>): string => execFileSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" })
    const begun = begunOf(run(["begin", ...input.begin]))
    await writeFiles(root, {
      ...Object.fromEntries(
        Object.entries(input.findings).map(([criterion, findings]) => [
          findingsFile(begun, criterion),
          JSON.stringify({ criterion, findings })
        ])
      ),
      ...(input.diff === undefined ? {} : { [`${begun.runDirectory}/.work/diff.json`]: JSON.stringify(input.diff) })
    })
    run(["finish", begun.runDirectory])
    const paths = await listFiles(root)
    return Object.fromEntries(
      await Promise.all(paths.map(async (path) => [relative(root, path).replaceAll("\\", "/"), await readFile(path, "utf8")] as const))
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
