/**
 * テスト用の実行。テストからだけ読み込む。
 */
import * as fc from "fast-check"
import type { Region, ReviewKind, ReviewRun } from "../../core/review-run.ts"

/** 実行の素。`toRun`で、添字の合った`ReviewRun`にする。 */
export interface RawRun {
  readonly kind: ReviewKind
  readonly successful: boolean
  readonly criteria: ReadonlyArray<string>
  readonly files: ReadonlyArray<string>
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

// 縮約の時に値から元を辿れるように、組み合わせの素は値の候補から選ぶ。
const PATHS = ["src/app/main.c", "src/app/util.c", "src/lib/a b.ts", "README.md", "日本語/ファイル.txt", "deep/x/y/z.py"]
const MESSAGES = ["変数名が役割を表していない。", "**太字**と`code`を含む", "emoji 🙂 と結合文字 é", "改行を\n含む"]

export const rawRun: fc.Arbitrary<RawRun> = fc.record({
  kind: fc.constantFrom<ReviewKind>("file", "folder", "diff"),
  successful: fc.boolean(),
  criteria: fc.uniqueArray(fc.constantFrom("naming", "security/input", "perf", "a-b_c"), { minLength: 1, maxLength: 3 }),
  files: fc.uniqueArray(fc.constantFrom(...PATHS), { minLength: 1, maxLength: 4 }),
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

export const toRun = (raw: RawRun): ReviewRun => {
  const prefix = raw.kind === "diff" ? "snapshot/after" : "snapshot"
  const used = new Set(raw.findings.map((finding) => finding.file % raw.files.length))
  return {
    kind: raw.kind,
    tool: { name: "swarm-review", version: "0.1.0" },
    startTime: "2026-12-11T08:13:00.000Z",
    endTime: "2026-12-11T08:21:40.000Z",
    successful: raw.successful,
    targets: raw.kind === "diff" ? ["v1", "v2"] : ["src"],
    criteria: raw.criteria.map((id) => ({ id, name: `観点 ${id}`, snapshot: `criteria/${id}.md` })),
    artifacts: raw.files.map((path, at) => ({
      uri: `${prefix}/${path}`,
      originalPath: path,
      encoding: "utf-8",
      snapshotStored: used.has(at)
    })),
    findings: raw.findings.map((finding, at) => ({
      guid: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
      criterionId: raw.criteria[finding.criterion % raw.criteria.length] ?? "",
      level: finding.level,
      message: finding.message,
      artifactIndex: finding.file % raw.files.length,
      region: region(finding)
    })),
    ...(raw.kind === "diff"
      ? {
          diff: {
            before: "v1",
            after: "v2",
            pairs: raw.files.map((path, at) => ({ path, status: "added" as const, before: null, after: at }))
          }
        }
      : {})
  }
}

/** 決まった値の実行。単体テストの出発点にする。 */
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
