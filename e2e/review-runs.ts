import { execFileSync } from "node:child_process"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { Schema } from "effect"
import { writeFiles } from "./vscode.ts"

const script = resolve(import.meta.dirname, "../skills/swarm-review/scripts/swarm-review.mjs")

interface Begun {
  readonly runDirectory: string
  readonly findingsFiles: ReadonlyMap<string, string>
}

const BeginOutput = Schema.fromJsonString(
  Schema.Struct({
    runDirectory: Schema.String,
    criteria: Schema.Array(Schema.Struct({ id: Schema.String, findings: Schema.String }))
  })
)

const begunOf = (output: string): Begun => {
  const begun = Schema.decodeSync(BeginOutput)(output)

  return { runDirectory: begun.runDirectory, findingsFiles: new Map(begun.criteria.map((criterion) => [criterion.id, criterion.findings])) }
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

interface DiffJson {
  readonly before: { readonly path: string; readonly label: string }
  readonly after: { readonly path: string; readonly label?: string }
  readonly changes: ReadonlyArray<{ readonly status: string; readonly before?: string; readonly after?: string }>
}

export interface ReviewInput {
  readonly files: Readonly<Record<string, string>>
  readonly begin: ReadonlyArray<string>
  readonly findings: Readonly<Record<string, ReadonlyArray<unknown>>>
  readonly diff?: {
    readonly before: Readonly<Record<string, string>>
    readonly spec: (before: string) => DiffJson
  }
}

export const reviewedWorkspace = async (input: ReviewInput): Promise<Readonly<Record<string, string>>> => {
  const root = await mkdtemp(join(tmpdir(), "e2e-run-"))

  try {
    await writeFiles(root, input.files)
    const run = (args: ReadonlyArray<string>): string => execFileSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" })
    const begun = begunOf(run(["begin", ...input.begin]))
    const before = `${begun.runDirectory}/.work/before`
    await writeFiles(root, {
      ...Object.fromEntries(
        Object.entries(input.findings).map(([criterion, findings]) => [
          findingsFile(begun, criterion),
          JSON.stringify({ criterion, findings })
        ])
      ),
      ...(input.diff === undefined
        ? {}
        : {
            ...Object.fromEntries(Object.entries(input.diff.before).map(([path, text]) => [`${before}/${path}`, text])),
            [`${begun.runDirectory}/.work/diff.json`]: JSON.stringify(input.diff.spec(before))
          })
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
