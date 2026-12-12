import * as fc from "fast-check"
import type { Artifact, DiffPair, DiffStatus, Region, ReviewKind, ReviewRun } from "../../core/review-run.ts"

export interface RawRun {
  readonly kind: ReviewKind
  readonly successful: boolean
  readonly criteria: ReadonlyArray<string>
  readonly files: ReadonlyArray<string>
  readonly statuses?: ReadonlyArray<DiffStatus>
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
const MESSAGES = ["変数名が役割を表していない。", "**太字**と`code`を含む", "emoji 🙂 と結合文字 é", "改行を\n含む"]

export const rawRun: fc.Arbitrary<RawRun> = fc.record({
  kind: fc.constantFrom<ReviewKind>("file", "folder", "diff"),
  successful: fc.boolean(),
  criteria: fc.uniqueArray(fc.constantFrom("naming", "security/input", "perf", "a-b_c"), { minLength: 1, maxLength: 3 }),
  files: fc.uniqueArray(fc.constantFrom(...PATHS), { minLength: 1, maxLength: 4 }),
  statuses: fc.array(fc.constantFrom<DiffStatus>("added", "deleted", "modified"), { minLength: 4, maxLength: 4 }),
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

interface Layout {
  readonly artifacts: ReadonlyArray<Omit<Artifact, "snapshotStored">>
  readonly pairs: ReadonlyArray<DiffPair>
}

const layout = (raw: RawRun): Layout => {
  if (raw.kind !== "diff") {
    return { artifacts: raw.files.map((path) => ({ uri: `snapshot/${path}`, originalPath: path, encoding: "utf-8" })), pairs: [] }
  }

  const artifacts: Array<Omit<Artifact, "snapshotStored">> = []

  const pairs = raw.files.map((path, at): DiffPair => {
    const status = raw.statuses?.[at] ?? "added"

    const push = (name: "before" | "after"): number => {
      artifacts.push({ uri: `snapshot/${name}/${path}`, originalPath: path, encoding: "utf-8" })

      return artifacts.length - 1
    }

    if (status === "added") return { path, status, before: null, after: push("after") }

    if (status === "deleted") return { path, status, before: push("before"), after: null }
    const before = push("before")

    return { path, status, before, after: push("after") }
  })

  return { artifacts, pairs }
}

export const toRun = (raw: RawRun): ReviewRun => {
  const { artifacts, pairs } = layout(raw)
  const used = new Set(raw.findings.map((finding) => finding.file % artifacts.length))

  const record = {
    tool: { name: "swarm-review", version: "0.1.0" },
    startTime: "2026-12-11T08:13:00.000Z",
    endTime: "2026-12-11T08:21:40.000Z",
    successful: raw.successful,
    targets: raw.kind === "diff" ? ["v1", "v2"] : ["src"],
    criteria: raw.criteria.map((id, at) => ({
      id,
      name: `観点 ${id}`,
      snapshot: `criteria/${id}.md`,
      completed: raw.successful || at > 0
    })),
    artifacts: artifacts.map((artifact, at) => ({ ...artifact, snapshotStored: used.has(at) })),
    findings: raw.findings.map((finding, at) => ({
      guid: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
      criterionId: raw.criteria[finding.criterion % raw.criteria.length] ?? "",
      level: finding.level,
      message: finding.message,
      artifactIndex: finding.file % artifacts.length,
      region: region(finding)
    }))
  }

  return raw.kind === "diff" ? { ...record, kind: raw.kind, diff: { before: "v1", after: "v2", pairs } } : { ...record, kind: raw.kind }
}

export const sampleRun: ReviewRun = toRun({
  kind: "folder",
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
