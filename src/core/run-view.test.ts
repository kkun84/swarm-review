import { assert, describe, expect, it } from "vitest"
import { findingGuid, sampleRun, toRun } from "../layers/test/runs.ts"
import { resultId } from "./review-run.ts"
import { fileDescription, filesWithFindings, pairView, placeFindings, ruleLabelOf, subjectLabel } from "./run-view.ts"

const finding = (file: number, startLine: number) => ({
  criterion: 0,
  file,
  level: "warning" as const,
  message: "m",
  startLine,
  lines: 0,
  startColumn: undefined,
  width: undefined
})

describe("filesWithFindings", () => {
  it("指摘のあるファイルだけを、artifactsの添字と指摘とともに挙げる", () => {
    expect(filesWithFindings(sampleRun)).toStrictEqual([{ path: "src/app/main.c", artifact: 0, findings: sampleRun.findings }])
  })

  it("差分では、指摘を変更の組ごとにまとめ、変更の種類を添える", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c", "c.c"],
      statuses: ["modified", "added", "deleted"],
      findings: [finding(0, 1), finding(1, 2), finding(2, 3)]
    })

    expect(
      filesWithFindings(run).map((file) => [file.path, file.pair, file.status, file.findings.map((item) => item.region.startLine)])
    ).toStrictEqual([
      ["a.c", 0, "modified", [1, 3]],
      ["b.c", 1, "added", [2]]
    ])
  })

  it("差分では、名前を変えたファイルを変更後のパスで挙げ、元のパスを添える", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c"],
      statuses: ["renamed"],
      findings: [finding(0, 1)]
    })

    expect(filesWithFindings(run)).toStrictEqual([{ path: "a.c", pair: 0, status: "renamed", from: "old/a.c", findings: run.findings }])
  })

  it("差分では、どの組にも無いファイルを1つの文書として挙げる", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c"],
      statuses: ["added", "unchanged"],
      findings: [finding(1, 4)]
    })

    expect(filesWithFindings(run)).toStrictEqual([{ path: "b.c", artifact: 1, findings: run.findings }])
  })

  it("差分で、同じ変更前のファイルから作った2つの組に指摘があれば、変更後のファイルごとに分ける", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c"],
      statuses: ["modified"],
      findings: [finding(0, 1)]
    })

    assert(run.kind === "diff")
    const copy = run.findings[0]
    assert(copy !== undefined)

    const shared = {
      ...run,
      artifacts: [...run.artifacts, { side: "after" as const, path: "b.c", contents: "" }],
      findings: [...run.findings, { ...copy, artifactIndex: 2 }],
      diff: {
        ...run.diff,
        pairs: [{ status: "copied" as const, before: 0, after: 2 }, ...run.diff.pairs]
      }
    }

    expect(filesWithFindings(shared).map((file) => [file.path, file.pair, file.from])).toStrictEqual([
      ["b.c", 0, "a.c"],
      ["a.c", 1, undefined]
    ])
  })
})

describe("fileDescription", () => {
  it("指摘の数を書き、名前を変えたファイルには元のパスを添える", () => {
    expect([
      fileDescription({ path: "a.c", artifact: 0, findings: sampleRun.findings }),
      fileDescription({ path: "a.c", pair: 0, from: "old/a.c", findings: [...sampleRun.findings, ...sampleRun.findings] })
    ]).toStrictEqual(["1", "2 · ← old/a.c"])
  })
})

describe("subjectLabel", () => {
  it("パスのレビューでは対象のパスを並べる", () => {
    expect(subjectLabel(toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["README.md"], findings: [] }))).toBe(
      "README.md, src"
    )
  })

  it("ルートのパスは.と書く", () => {
    assert(sampleRun.kind === "paths")

    expect(subjectLabel({ ...sampleRun, targets: [{ path: "", directory: true }] })).toBe(".")
  })

  it("差分のレビューでは変更前と変更後を矢印でつなぐ", () => {
    const raw = { kind: "diff" as const, successful: true, criteria: ["naming"], files: ["a.c"], findings: [] }

    expect([subjectLabel(toRun(raw)), subjectLabel(toRun({ ...raw, afterRevision: true }))]).toStrictEqual([
      "v1.0 → 作業ツリー",
      "v1.0 → main"
    ])
  })
})

describe("pairView", () => {
  it("片側の無い組では、無い側もある側のパスで表す", () => {
    const run = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["added"], findings: [] })
    assert(run.kind === "diff")
    const pair = run.diff.pairs[0]
    assert(pair !== undefined)

    expect(pairView(run, pair)).toStrictEqual({ path: "a.c", before: { artifact: null, path: "a.c" }, after: { artifact: 0, path: "a.c" } })
  })

  it("名前を変えた組では、それぞれの側のパスを持つ", () => {
    const run = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["renamed"], findings: [] })
    assert(run.kind === "diff")
    const pair = run.diff.pairs[0]
    assert(pair !== undefined)

    expect(pairView(run, pair)).toStrictEqual({
      path: "a.c",
      before: { artifact: 0, path: "old/a.c" },
      after: { artifact: 1, path: "a.c" }
    })
  })
})

describe("ruleLabelOf", () => {
  it("観点の短い説明を使い、短い説明の無い観点と知らない観点はidのまま書く", () => {
    const run = toRun({ kind: "paths", successful: true, withCriteria: false, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })

    expect([ruleLabelOf(run, "naming"), ruleLabelOf(run, "perf"), ruleLabelOf(run, "unknown")]).toStrictEqual([
      "観点 naming",
      "perf",
      "unknown"
    ])
  })
})

const withContents = (contents: string) => ({
  ...sampleRun,
  artifacts: sampleRun.artifacts.map((artifact, at) => (at === 0 ? { ...artifact, contents } : artifact))
})

describe("placeFindings", () => {
  it("指摘の範囲を0始まりの行と文字に直し、終わりの列が無ければ行末までにする", () => {
    const run = withContents("int a;\r\n  tmp2 = 1;\n")

    const placed = placeFindings(
      {
        ...run,
        findings: [
          {
            guid: findingGuid(0),
            ruleId: "naming",
            level: "warning",
            message: "m",
            artifactIndex: 0,
            region: { startLine: 2, startColumn: 3, endColumn: 7 },
            replies: []
          },
          {
            guid: findingGuid(1),
            ruleId: "naming",
            level: "note",
            message: "n",
            artifactIndex: 0,
            region: { startLine: 2 },
            replies: []
          }
        ]
      },
      0
    )

    expect(placed.map(({ rule, range }) => ({ rule, range }))).toStrictEqual([
      { rule: "観点 naming", range: { startLine: 1, startCharacter: 2, endLine: 1, endCharacter: 6 } },
      { rule: "観点 naming", range: { startLine: 1, startCharacter: 0, endLine: 1, endCharacter: 11 } }
    ])
  })

  it("他のファイルの指摘は含めない", () => {
    expect(placeFindings(sampleRun, 1)).toStrictEqual([])
  })
})

describe("resultId", () => {
  it.each([
    [".review-history/20261211-171300-0001.reviewdesk.sarif", "20261211-171300-0001"],
    ["pr-42.reviewdesk.sarif", "pr-42"],
    ["other/tool.sarif", "tool.sarif"],
    [".review-history/.reviewdesk.sarif", ".reviewdesk.sarif"]
  ])("%sから実行の識別子%sを取り出す", (path, expected) => {
    expect(resultId(path)).toBe(expected)
  })
})
