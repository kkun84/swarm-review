import { describe, expect, it } from "vitest"
import { sampleRun, toRun } from "../layers/test/runs.ts"
import { runOverview } from "./run-overview.ts"

const finding = (criterion: number, file: number, level: "error" | "warning" | "note") => ({
  criterion,
  file,
  level,
  message: "m",
  startLine: 1,
  lines: 0,
  startColumn: undefined,
  width: undefined
})

describe("runOverview", () => {
  it("フォルダのレビューでは、対象、ツール、時刻、件数を挙げる", () => {
    const overview = runOverview(sampleRun)

    expect(overview).toMatchObject({
      kind: "paths",
      subject: "src",
      successful: true,
      tool: { name: "reviewdesk", version: "0.1.0" },
      startTime: "2026-12-11T08:13:00.000Z",
      endTime: "2026-12-11T08:21:40.000Z",
      findings: 1,
      levels: { error: 0, warning: 1, note: 0 },
      scope: { kind: "paths", targets: [{ path: "src", directory: true }] }
    })
    expect(overview.files.map((file) => [file.path, file.findings.length])).toStrictEqual([["src/app/main.c", 1]])
  })

  it("開始から終了までの時間を、時、分、秒に分ける", () => {
    expect(
      runOverview({ ...sampleRun, startTime: "2026-12-11T08:13:00.000Z", endTime: "2026-12-11T10:21:40.900Z" }).duration
    ).toStrictEqual({
      hours: 2,
      minutes: 8,
      seconds: 40
    })
  })

  it("開始と終了が同じ時刻なら、所要時間は0秒にする", () => {
    expect(
      runOverview({ ...sampleRun, startTime: "2026-12-11T08:13:00.000Z", endTime: "2026-12-11T08:13:00.000Z" }).duration
    ).toStrictEqual({
      hours: 0,
      minutes: 0,
      seconds: 0
    })
  })

  it("終了が開始より前か、時刻を読めない時は、所要時間を出さない", () => {
    expect(
      runOverview({ ...sampleRun, startTime: "2026-12-11T08:13:00.000Z", endTime: "2026-12-11T08:12:59.000Z" }).duration
    ).toBeUndefined()
    expect(runOverview({ ...sampleRun, startTime: "not a time" }).duration).toBeUndefined()
  })
})

describe("runOverviewの件数", () => {
  it("重大度ごとと観点ごとに指摘を数え、観点を終えたかを添える", () => {
    const run = toRun({
      kind: "paths",
      successful: false,
      criteria: ["naming", "perf"],
      files: ["src/a.c", "src/b.c"],
      findings: [finding(0, 0, "error"), finding(0, 1, "warning"), finding(1, 0, "warning"), finding(0, 0, "note")]
    })

    const overview = runOverview(run)

    expect(overview.levels).toStrictEqual({ error: 1, warning: 2, note: 1 })
    expect(overview.rules).toStrictEqual([
      { id: "naming", title: "観点 naming", findings: 3, completed: false },
      { id: "perf", title: "観点 perf", findings: 1, completed: true }
    ])
    expect(overview.hasCriteria).toBe(true)
    expect(overview.successful).toBe(false)
  })

  it("観点ファイルの無い実行では、観点ごとに数えるが、観点を終えたかは添えず、短い説明の無い観点はidで示す", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      withCriteria: false,
      criteria: ["naming", "perf"],
      files: ["src/a.c"],
      findings: [finding(1, 0, "warning")]
    })

    const overview = runOverview(run)

    expect([overview.hasCriteria, overview.rules]).toStrictEqual([
      false,
      [
        { id: "naming", title: "観点 naming", findings: 0 },
        { id: "perf", title: "perf", findings: 1 }
      ]
    ])
  })

  it("差分のレビューでは、比べた2つの状態と、指摘のあるファイルを変更の種類とともに挙げる", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c", "c.c"],
      statuses: ["renamed", "added", "modified"],
      findings: [finding(0, 0, "warning"), finding(0, 1, "note")]
    })

    const overview = runOverview(run)

    expect(overview).toMatchObject({
      subject: "v1.0 → 作業ツリー",
      scope: { kind: "diff", before: { label: "v1.0" }, after: { workingTree: "", label: "作業ツリー" } }
    })
    expect(overview.files.map((file) => [file.path, file.status, file.from, file.findings.length])).toStrictEqual([
      ["a.c", "renamed", "old/a.c", 1],
      ["b.c", "added", undefined, 1]
    ])
  })
})

describe("runOverviewのレビューしたファイル", () => {
  it("パスのレビューでは、レビューした全てのファイルを指摘の件数とともに挙げ、指摘のあるファイルには開く先を添える", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["src/a.c", "src/b.c", "lib/c.c"],
      listed: [{ path: "src/clean.c", status: "modified" }],
      findings: [finding(0, 0, "warning"), finding(0, 0, "note"), finding(0, 2, "error")]
    })

    const overview = runOverview(run)

    expect(overview.files.map((file) => file.path)).toStrictEqual(["src/a.c", "lib/c.c"])
    expect(overview.reviewed).toStrictEqual([
      { path: "src/a.c", findings: 2, file: 0 },
      { path: "src/b.c", findings: 0 },
      { path: "src/clean.c", findings: 0 }
    ])
    expect(overview.unreviewed).toStrictEqual([1])
  })

  it("差分のレビューでは、全ての変更を変更の種類とともに挙げ、変更していないファイルの指摘はレビューしたファイルの外に分ける", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c"],
      statuses: ["renamed", "unchanged"],
      listed: [
        { path: "c.c", status: "deleted" },
        { path: "d.c", status: "copied" }
      ],
      findings: [finding(0, 0, "warning"), finding(0, 1, "warning")]
    })

    const overview = runOverview(run)

    expect(overview.reviewed).toStrictEqual([
      { path: "a.c", status: "renamed", from: "old/a.c", findings: 1, file: 0 },
      { path: "c.c", status: "deleted", findings: 0 },
      { path: "d.c", status: "copied", from: "old/d.c", findings: 0 }
    ])
    expect(overview.unreviewed).toStrictEqual([1])
    expect(overview.files[1]?.path).toBe("b.c")
  })
})
