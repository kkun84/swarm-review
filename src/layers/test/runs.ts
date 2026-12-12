import * as fc from "fast-check"
import { isWithin } from "../../core/paths.ts"
import type { Artifact, DiffInfo, DiffPair, DiffStatus, Region, ReviewKind, ReviewRun } from "../../core/review-run.ts"

export type RawStatus = DiffStatus | "unchanged"

export interface RawRun {
  readonly kind: ReviewKind
  readonly successful: boolean
  readonly criteria: ReadonlyArray<string>
  readonly files: ReadonlyArray<string>
  readonly statuses?: ReadonlyArray<RawStatus>
  readonly afterRevision?: boolean
  readonly findings: ReadonlyArray<{
    readonly criterion: number
    readonly file: number
    readonly level: "error" | "warning" | "note"
    readonly message: string
    readonly startLine: number
    readonly lines: number
    readonly startColumn: number | undefined
    readonly width: number | undefined
  }>
}

const PATHS = ["src/app/main.c", "src/app/util.c", "src/lib/a b.ts", "README.md", "日本語/ファイル.txt", "deep/x/y/z.py"]
const MESSAGES = ["変数名が役割を表していない。", "if (a) { b }や{0}、{{を含む", "emoji 🙂 と結合文字 é", "改行を\n含む"]

export const rawRun: fc.Arbitrary<RawRun> = fc.record({
  kind: fc.constantFrom<ReviewKind>("paths", "diff"),
  successful: fc.boolean(),
  criteria: fc.uniqueArray(fc.constantFrom("naming", "security/input", "perf", "a-b_c"), { minLength: 1, maxLength: 3 }),
  files: fc.uniqueArray(fc.constantFrom(...PATHS), { minLength: 1, maxLength: 4 }),
  statuses: fc.array(fc.constantFrom<RawStatus>("added", "deleted", "modified", "renamed", "copied", "unchanged"), {
    minLength: 4,
    maxLength: 4
  }),
  afterRevision: fc.boolean(),
  findings: fc.array(
    fc.record({
      criterion: fc.nat(10),
      file: fc.nat(10),
      level: fc.constantFrom("error", "warning", "note"),
      message: fc.constantFrom(...MESSAGES),
      startLine: fc.integer({ min: 1, max: 200 }),
      lines: fc.nat(2),
      startColumn: fc.option(fc.integer({ min: 1, max: 80 }), { nil: undefined }),
      width: fc.option(fc.nat(20), { nil: undefined })
    }),
    { maxLength: 6 }
  )
})

const region = (finding: RawRun["findings"][number]): Region => {
  const endLine = finding.startLine + finding.lines

  return {
    startLine: finding.startLine,
    ...(finding.startColumn === undefined ? {} : { startColumn: finding.startColumn }),
    ...(finding.lines === 0 ? {} : { endLine }),
    ...(finding.width === undefined ? {} : { endColumn: (finding.lines === 0 ? (finding.startColumn ?? 1) : 1) + finding.width })
  }
}

export const contentsOf = (path: string): string => `// ${path}\n`

interface Layout {
  readonly artifacts: ReadonlyArray<Artifact>
  readonly pairs: ReadonlyArray<DiffPair>
}

const layout = (raw: RawRun): Layout => {
  if (raw.kind !== "diff") {
    return { artifacts: raw.files.map((path) => ({ side: undefined, path, contents: contentsOf(path) })), pairs: [] }
  }

  const artifacts: Array<Artifact> = []

  const push = (name: "before" | "after", path: string): number => {
    artifacts.push({ side: name, path, contents: contentsOf(`${name}/${path}`) })

    return artifacts.length - 1
  }

  const pairs = raw.files.flatMap((path, at): ReadonlyArray<DiffPair> => {
    const status = raw.statuses?.[at] ?? "added"

    if (status === "unchanged") {
      push("after", path)

      return []
    }

    if (status === "added") return [{ status, before: null, after: push("after", path) }]

    if (status === "deleted") {
      push("before", path)

      return []
    }

    const before = push("before", status === "modified" ? path : `old/${path}`)

    return [{ status, before, after: push("after", path) }]
  })

  return { artifacts, pairs }
}

const REPOSITORY = "https://github.com/example/app.git"

const WORK = ".review-history/20261211T081300Z-3fa9/.work"

const BEFORE = {
  path: `${WORK}/before`,
  label: "v1.0",
  revision: { repositoryUri: REPOSITORY, revisionId: "1111111111111111111111111111111111111111" }
}

const states = (afterRevision: boolean): Omit<DiffInfo, "pairs"> =>
  afterRevision
    ? {
        before: BEFORE,
        after: {
          path: `${WORK}/after`,
          label: "main",
          revision: { repositoryUri: REPOSITORY, revisionId: "2222222222222222222222222222222222222222", branch: "main" }
        }
      }
    : { before: BEFORE, after: { path: "", label: "作業ツリー" } }

export const toRun = (raw: RawRun): ReviewRun => {
  const { artifacts, pairs } = layout(raw)
  const findable = artifacts.flatMap((artifact, at) => (artifact.side === "before" ? [] : [at]))

  const record = {
    tool: { name: "swarm-review", version: "0.1.0" },
    startTime: "2026-12-11T08:13:00.000Z",
    endTime: "2026-12-11T08:21:40.000Z",
    successful: raw.successful,
    criteria: raw.criteria.map((id, at) => ({
      id,
      name: `観点 ${id}`,
      help: at === 0 ? `# 観点 ${id}\n\n**太字**の説明\n\n${"`".repeat(4)}c\nif (a) { b }\n${"`".repeat(4)}\n` : "",
      completed: raw.successful || at > 0
    })),
    artifacts,
    findings: (findable.length === 0 ? [] : raw.findings).map((finding, at) => ({
      guid: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
      criterionId: raw.criteria[finding.criterion % raw.criteria.length] ?? "",
      level: finding.level,
      message: finding.message,
      artifactIndex: findable[finding.file % findable.length] ?? 0,
      region: region(finding)
    }))
  }

  return raw.kind === "diff"
    ? { ...record, kind: raw.kind, diff: { ...states(raw.afterRevision === true), pairs } }
    : { ...record, kind: raw.kind, targets: ["src", ...raw.files.slice(0, 1).filter((path) => !isWithin(path, "src"))].toSorted() }
}

export const sampleRun: ReviewRun = toRun({
  kind: "paths",
  successful: true,
  criteria: ["naming"],
  files: ["src/app/main.c", "src/app/clean.c"],
  findings: [
    {
      criterion: 0,
      file: 0,
      level: "warning",
      message: "変数名tmp2は役割が読み取れない。",
      startLine: 42,
      lines: 0,
      startColumn: 5,
      width: 4
    }
  ]
})
