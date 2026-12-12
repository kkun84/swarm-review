import { execFileSync } from "node:child_process"
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { Schema } from "effect"
import { writeFiles } from "./vscode.ts"

const script = resolve(import.meta.dirname, "../skills/swarm-review/scripts/swarm-review.mjs")

interface Begun {
  readonly workDirectory: string
  readonly beforeDirectory: string | undefined
  readonly diffFile: string | undefined
  readonly findingsFiles: ReadonlyMap<string, string>
}

const BeginOutput = Schema.fromJsonString(
  Schema.Struct({
    workDirectory: Schema.String,
    beforeDirectory: Schema.optional(Schema.String),
    diffFile: Schema.optional(Schema.String),
    criteria: Schema.Array(Schema.Struct({ id: Schema.String, findings: Schema.String }))
  })
)

const begunOf = (output: string): Begun => {
  const begun = Schema.decodeSync(BeginOutput)(output)

  return {
    workDirectory: begun.workDirectory,
    beforeDirectory: begun.beforeDirectory,
    diffFile: begun.diffFile,
    findingsFiles: new Map(begun.criteria.map((criterion) => [criterion.id, criterion.findings]))
  }
}

const writeAbsolute = async (files: Readonly<Record<string, string>>): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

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
  readonly before: Readonly<Record<string, string>>
  readonly after: Readonly<Record<string, string>>
  readonly changes: ReadonlyArray<{ readonly status: string; readonly before?: string; readonly after?: string }>
}

export interface ReviewInput {
  readonly files: Readonly<Record<string, string>>
  readonly begin: ReadonlyArray<string>
  readonly findings: Readonly<Record<string, ReadonlyArray<unknown>>>
  readonly diff?: {
    readonly before: Readonly<Record<string, string>>
    readonly spec: DiffJson
  }
}

export const reviewedWorkspace = async (input: ReviewInput): Promise<Readonly<Record<string, string>>> => {
  const root = await mkdtemp(join(tmpdir(), "e2e-run-"))

  try {
    await writeFiles(root, input.files)
    const run = (args: ReadonlyArray<string>): string => execFileSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" })
    const begun = begunOf(run(["begin", ...input.begin]))
    const { beforeDirectory, diffFile } = begun
    await writeAbsolute({
      ...Object.fromEntries(
        Object.entries(input.findings).map(([criterion, findings]) => [
          findingsFile(begun, criterion),
          findings.map((finding) => `${JSON.stringify(finding)}\n`).join("")
        ])
      ),
      ...(input.diff === undefined || beforeDirectory === undefined || diffFile === undefined
        ? {}
        : {
            ...Object.fromEntries(Object.entries(input.diff.before).map(([path, text]) => [join(beforeDirectory, path), text])),
            [diffFile]: JSON.stringify(input.diff.spec)
          })
    })
    run(["finish", begun.workDirectory])

    if (await exists(begun.workDirectory)) {
      throw new TypeError(`finishが作業フォルダを消しませんでした: ${begun.workDirectory}`)
    }

    const paths = await listFiles(root)

    return Object.fromEntries(
      await Promise.all(paths.map(async (path) => [relative(root, path).replaceAll("\\", "/"), await readFile(path, "utf8")] as const))
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
