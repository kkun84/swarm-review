import { Result } from "effect"
import * as fc from "fast-check"
import { actionOfState, createReply, type FindingState, type Reply, type ReplyInput } from "../../core/finding-response.ts"
import type { Fix } from "../../core/fix.ts"
import { isWithin } from "../../core/paths.ts"
import { renderSarif, reviewRun, sortChanges, type RunInput } from "../../core/review-run.ts"
import { uuidFromBytes } from "../../core/uuid.ts"
import type {
  Artifact,
  Criteria,
  DiffChange,
  DiffInfo,
  DiffPair,
  DiffStatus,
  Region,
  ReviewKind,
  ReviewRun,
  Rule
} from "../../core/review-run.ts"

export type RawStatus = DiffStatus | "unchanged"

export interface RawRun {
  readonly kind: ReviewKind
  readonly successful: boolean
  readonly withCriteria?: boolean
  readonly criteria: ReadonlyArray<string>
  readonly files: ReadonlyArray<string>
  readonly statuses?: ReadonlyArray<RawStatus>
  readonly listed?: ReadonlyArray<RawListed>
  readonly afterRevision?: boolean
  readonly workingTree?: string
  readonly findings: ReadonlyArray<{
    readonly criterion: number
    readonly file: number
    readonly level: "error" | "warning" | "note"
    readonly message: string
    readonly startLine: number
    readonly lines: number
    readonly startColumn: number | undefined
    readonly width: number | undefined
    readonly replies?: ReadonlyArray<RawReply>
    readonly fix?: RawFix
  }>
}

interface RawListed {
  readonly path: string
  readonly status: DiffStatus
}

interface RawReply {
  readonly agent: boolean
  readonly text: string
  readonly state: FindingState | undefined
}

const REPLY_TEXTS = ["", " ", "直した。", "仕様どおりなので直さない。{0}も文字のまま", "改行を\n含む"]

const rawReply: fc.Arbitrary<RawReply> = fc
  .record({
    agent: fc.boolean(),
    text: fc.constantFrom(...REPLY_TEXTS),
    state: fc.constantFrom<FindingState | undefined>(undefined, "open", "completed", "not_planned")
  })
  .filter((raw) => !(raw.agent && raw.state === "not_planned"))

const replyText = (raw: RawReply): string =>
  raw.text.trim() === "" && (raw.state === undefined || raw.state === "not_planned") ? "理由" : raw.text

const numberedUuid = (tag: number, first: number, second: number): string =>
  uuidFromBytes([
    tag,
    (first >> 8) & 0xff,
    first & 0xff,
    (second >> 8) & 0xff,
    second & 0xff,
    ...Array.from({ length: 11 }, (_, byte) => byte + 5)
  ])

export const findingGuid = (at: number): string => numberedUuid(0xf0, at, 0)

export const replyIdOf = (finding: number, reply: number): string => numberedUuid(0xee, finding, reply)

export const RUN_GUID = "5f0c6f1e-8d2b-4c3a-9e7d-1a2b3c4d5e6f"

export const checkedRun = (input: RunInput): ReviewRun => Result.getOrThrow(reviewRun(input))

export const replyFrom = (input: ReplyInput): Reply => Result.getOrThrow(createReply(input))

const replyOf = (raw: RawReply, finding: number, at: number): Reply =>
  replyFrom({
    id: replyIdOf(finding, at),
    time: `2026-12-12T0${at % 10}:00:00.000Z`,
    author: raw.agent ? { name: "GitHub Copilot", kind: "agent" } : { name: "suzuki", kind: "person" },
    action: actionOfState(raw.state),
    text: replyText(raw)
  })

const PATHS = ["src/app/main.c", "src/app/util.c", "src/lib/a b.ts", "README.md", "日本語/ファイル.txt", "deep/x/y/z.py"]
const MESSAGES = ["変数名が役割を表していない。", "if (a) { b }や{0}、{{を含む", "emoji 🙂 と結合文字 é", "改行を\n含む"]

const FIX_LINES: ReadonlyArray<ReadonlyArray<string>> = [
  [],
  [""],
  ["  return count {0};"],
  ["if (a) {", "  b();", "}", ""],
  ["emoji 🙂 と結合文字 é"]
]

interface RawFix {
  readonly description: string
  readonly lines: number
}

const rawFix: fc.Arbitrary<RawFix> = fc.record({
  description: fc.constantFrom(...MESSAGES),
  lines: fc.nat(FIX_LINES.length - 1)
})

const fixOf = (raw: RawFix): Fix => ({ description: raw.description, lines: FIX_LINES[raw.lines] ?? [] })

export const rawRun: fc.Arbitrary<RawRun> = fc.record({
  kind: fc.constantFrom<ReviewKind>("paths", "diff"),
  successful: fc.boolean(),
  withCriteria: fc.boolean(),
  criteria: fc.uniqueArray(fc.constantFrom("naming", "security/input", "perf", "a-b_c"), { minLength: 1, maxLength: 3 }),
  files: fc.uniqueArray(fc.constantFrom(...PATHS), { minLength: 1, maxLength: 4 }),
  statuses: fc.array(fc.constantFrom<RawStatus>("added", "deleted", "modified", "renamed", "copied", "unchanged"), {
    minLength: 4,
    maxLength: 4
  }),
  listed: fc.uniqueArray(
    fc.record({
      path: fc.constantFrom("src/clean.c", "src/sub/no findings.md", "src/日本語.txt"),
      status: fc.constantFrom<DiffStatus>("added", "deleted", "modified", "renamed", "copied")
    }),
    { maxLength: 3, selector: (listed) => listed.path }
  ),
  afterRevision: fc.boolean(),
  findings: fc.array(
    fc.record(
      {
        criterion: fc.nat(10),
        file: fc.nat(10),
        level: fc.constantFrom("error", "warning", "note"),
        message: fc.constantFrom(...MESSAGES),
        startLine: fc.integer({ min: 1, max: 200 }),
        lines: fc.nat(2),
        startColumn: fc.option(fc.integer({ min: 1, max: 80 }), { nil: undefined }),
        width: fc.option(fc.nat(20), { nil: undefined }),
        replies: fc.array(rawReply, { maxLength: 3 }),
        fix: rawFix
      },
      { requiredKeys: ["criterion", "file", "level", "message", "startLine", "lines", "startColumn", "width"] }
    ),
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

const SNAPSHOT_LINES = 210

const LINE_WIDTH = 100

export const contentsOf = (path: string): string =>
  [`// ${path}`, ...Array.from({ length: SNAPSHOT_LINES - 1 }, (_, at) => `line ${at + 2}`), ""]
    .map((line) => (line === "" ? line : line.padEnd(LINE_WIDTH, " ")))
    .join("\n")

interface Layout {
  readonly artifacts: ReadonlyArray<Artifact>
  readonly pairs: ReadonlyArray<DiffPair>
  readonly changes: ReadonlyArray<DiffChange>
}

const changeOf = (status: DiffStatus, path: string): DiffChange => {
  if (status === "added") return { status, before: null, after: path }

  if (status === "deleted") return { status, before: path, after: null }

  return { status, before: status === "modified" ? path : `old/${path}`, after: path }
}

const layout = (raw: RawRun): Layout => {
  if (raw.kind !== "diff") {
    return { artifacts: raw.files.map((path) => ({ side: undefined, path, contents: contentsOf(path) })), pairs: [], changes: [] }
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

  const reviewed = raw.files.flatMap((path, at): ReadonlyArray<DiffChange> => {
    const status = raw.statuses?.[at] ?? "added"

    return status === "unchanged" ? [] : [changeOf(status, path)]
  })

  const listed = (raw.listed ?? []).map((item) => changeOf(item.status, item.path))

  return { artifacts, pairs, changes: sortChanges([...reviewed, ...listed]) }
}

const REPOSITORY = "https://github.com/example/app.git"

const BEFORE = {
  label: "v1.0",
  revision: { repositoryUri: REPOSITORY, revisionId: "1111111111111111111111111111111111111111" }
}

const states = (afterRevision: boolean, workingTree: string): Omit<DiffInfo, "pairs" | "changes"> =>
  afterRevision
    ? {
        before: BEFORE,
        after: {
          label: "main",
          revision: { repositoryUri: REPOSITORY, revisionId: "2222222222222222222222222222222222222222", branch: "main" }
        }
      }
    : { before: BEFORE, after: { workingTree, label: "作業ツリー" } }

const FENCE = "`".repeat(4)

const ruleOf = (id: string, withCriteria: boolean): Rule =>
  withCriteria || id === "naming"
    ? {
        id,
        shortDescription: `観点 ${id}`,
        fullDescription: `${id}の観点で問題を探す。{0}のような波括弧も文字のまま書く。`,
        ...(id === "naming" ? { helpUri: "https://example.com/rules/naming" } : {})
      }
    : { id }

const bodyOf = (id: string): string => (id === "naming" ? `# 観点 naming\n\n${FENCE}c\nif (a) { b }\n${FENCE}\n` : `# 観点 ${id}\n\n本文\n`)

const criteriaOf = (raw: RawRun): { readonly criteria?: Criteria } =>
  raw.withCriteria === false
    ? {}
    : {
        criteria: {
          folder: "review-criteria",
          documents: raw.criteria.map((id) => ({ ruleId: id, body: bodyOf(id) })),
          unfinished: raw.successful ? [] : raw.criteria.slice(0, 1)
        }
      }

const pathsRun = <R extends object>(record: R, raw: RawRun) => {
  const targets = [
    { path: "src", directory: true },
    ...raw.files
      .slice(0, 1)
      .filter((path) => !isWithin(path, "src"))
      .map((path) => ({ path, directory: false }))
  ].toSorted((left, right) => (left.path < right.path ? -1 : 1))

  const files = [...raw.files, ...(raw.listed ?? []).map((item) => item.path)].filter((path) =>
    targets.some((target) => isWithin(path, target.path))
  )

  return { ...record, kind: "paths" as const, targets, files: files.toSorted() }
}

export const toRun = (raw: RawRun): ReviewRun => {
  const { artifacts, pairs, changes } = layout(raw)
  const findable = artifacts.flatMap((artifact, at) => (artifact.side === "before" ? [] : [at]))

  const record = {
    guid: RUN_GUID,
    tool: { name: "reviewdesk", version: "0.1.0" },
    startTime: "2026-12-11T08:13:00.000Z",
    endTime: "2026-12-11T08:21:40.000Z",
    successful: raw.successful,
    rules: raw.criteria.map((id) => ruleOf(id, raw.withCriteria !== false)),
    ...criteriaOf(raw),
    artifacts,
    findings: (findable.length === 0 ? [] : raw.findings).map((finding, at) =>
      Object.assign(
        {
          guid: findingGuid(at),
          ruleId: raw.criteria[finding.criterion % raw.criteria.length] ?? "",
          level: finding.level,
          message: finding.message,
          artifactIndex: findable[finding.file % findable.length] ?? 0,
          region: region(finding),
          replies: (finding.replies ?? []).map((reply, index) => replyOf(reply, at, index))
        },
        finding.fix === undefined ? {} : { fix: fixOf(finding.fix) }
      )
    )
  }

  return checkedRun(
    raw.kind === "diff"
      ? { ...record, kind: raw.kind, diff: { ...states(raw.afterRevision === true, raw.workingTree ?? ""), changes, pairs } }
      : pathsRun(record, raw)
  )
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

export const sampleSarif = renderSarif(sampleRun)
