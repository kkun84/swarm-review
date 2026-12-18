import { assert, describe, expect, it } from "vitest"
import { findingTable, toCsv } from "./finding-table.ts"
import { parseSarif } from "./parse-run.ts"
import { findingViews, openCount } from "./replies.ts"
import { renderSarif, type ReviewRun } from "./review-run.ts"
import { runOverview } from "./run-overview.ts"
import { toRun, type RawRun } from "../layers/test/runs.ts"

const FILES = 5
const LINES_PER_FILE = 5000
const FINDINGS = 200
const FINDING_SPACING = 100
const FIRST_FINDING_LINE = 10
const TIME_LIMIT_MS = 5000
const CRITERIA = ["naming", "security/input", "perf"]
const LEVELS = ["error", "warning", "note"] as const
const HEADER_LINES = 1

const paths = Array.from({ length: FILES }, (_, at) => `src/module${at}.c`)

const lineOf = (file: number, line: number): string => (line % 7 === 0 ? "}" : `int module${file}_value${line};`)

const snapshotOf = (file: number): string => `${Array.from({ length: LINES_PER_FILE }, (_, at) => lineOf(file, at + 1)).join("\n")}\n`

const fileOf = (finding: number): number => finding % FILES

const startLineOf = (finding: number): number => FIRST_FINDING_LINE + Math.floor(finding / FILES) * FINDING_SPACING

const extraLinesOf = (finding: number): number => finding % 3

const isEdited = (finding: number): boolean => finding % 10 === 0

const findings = Array.from({ length: FINDINGS }, (_, at) => at)

const rawRun: RawRun = {
  kind: "paths",
  successful: true,
  criteria: CRITERIA,
  files: paths,
  findings: findings.map((at) => ({
    criterion: at % CRITERIA.length,
    file: fileOf(at),
    level: LEVELS[at % LEVELS.length] ?? "note",
    message: `指摘${at}: 変数名が役割を表していない。`,
    startLine: startLineOf(at),
    lines: extraLinesOf(at),
    startColumn: undefined,
    width: undefined,
    replies:
      at % 3 === 0
        ? [
            { agent: true, text: "確認した。", state: undefined },
            { agent: false, text: "直してほしい。", state: undefined }
          ]
        : [],
    ...(at % 4 === 0 ? { fix: { description: "名前を直す。", lines: 2 } } : {})
  }))
}

const generated = toRun(rawRun)

const reviewed: ReviewRun = {
  ...generated,
  artifacts: generated.artifacts.map((artifact, at) => ({ side: artifact.side, path: artifact.path, contents: snapshotOf(at) }))
}

const currentOf = (file: number): string => {
  const lines = snapshotOf(file).split("\n")

  for (const finding of findings.filter((at) => fileOf(at) === file && isEdited(at))) {
    lines[startLineOf(finding) - 1] = `int edited${finding};`
  }

  return ["// 先頭に足した行", ...lines].join("\n")
}

const currents = new Map(paths.map((path, at) => [path, currentOf(at)] as const))

const expectedAnchor = (finding: number) =>
  isEdited(finding)
    ? { kind: "outdated" }
    : {
        kind: "current",
        startLine: startLineOf(finding) + HEADER_LINES,
        endLine: startLineOf(finding) + extraLinesOf(finding) + HEADER_LINES
      }

const pipeline = () => {
  const started = performance.now()
  const parsed = parseSarif(renderSarif(reviewed))

  assert(parsed.ok, parsed.ok ? "" : parsed.reason)

  const views = findingViews(parsed.run, currents)
  const overview = runOverview(parsed.run)
  const table = findingTable(views)
  const csv = toCsv(table)

  return { elapsed: performance.now() - started, parsed: parsed.run, views, overview, table, csv }
}

describe("大きなファイルと大量の指摘の処理", () => {
  const result = pipeline()

  it(`${FILES}ファイル、計${FILES * LINES_PER_FILE}行、${FINDINGS}件の指摘の処理が${TIME_LIMIT_MS}ミリ秒に収まる`, () => {
    expect(result.elapsed).toBeLessThan(TIME_LIMIT_MS)
  })

  it("結果ファイルへの書き出しと読み込みで、全ての指摘と5,000行のスナップショットが欠けない", () => {
    expect(result.parsed.findings).toHaveLength(FINDINGS)
    expect(result.parsed).toStrictEqual(reviewed)

    for (const artifact of result.parsed.artifacts) {
      expect(artifact.contents.split("\n")).toHaveLength(LINES_PER_FILE + 1)
    }
  })

  it("今のファイルの先頭に1行足し、一部の指摘の行を書き換えても、全ての指摘が正しい行に対応づく", () => {
    expect(result.views.map((view) => view.anchor)).toStrictEqual(findings.map((at) => expectedAnchor(at)))
  })

  it("概要が全ての指摘を、ファイルごと、重大度ごと、観点ごとに数える", () => {
    const { overview } = result

    expect(overview.findings).toBe(FINDINGS)
    expect(overview.levels).toStrictEqual({ error: 67, warning: 67, note: 66 })
    expect(overview.files.map((file) => file.findings.length)).toStrictEqual(paths.map(() => FINDINGS / FILES))
    expect(overview.rules.map((rule) => rule.findings)).toStrictEqual([67, 67, 66])
    expect(openCount(result.parsed)).toBe(overview.levels.error + overview.levels.warning)
  })

  it("指摘の表とCSVが、見出しに続けて全ての指摘を1行ずつ出す", () => {
    expect(result.table).toHaveLength(FINDINGS + 1)
    expect(result.csv.split("\r\n")).toHaveLength(FINDINGS + 2)
  })
})
