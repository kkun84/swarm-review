import { assert, describe, expect, it } from "vitest"
import { sampleRun, toRun } from "../layers/test/runs.ts"
import { affectsRunList, filesWithFindings, localTimeLabel } from "./run-view.ts"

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

  it("差分では、変更前と変更後の指摘を対ごとにまとめる", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c", "c.c"],
      statuses: ["modified", "added", "deleted"],
      findings: [finding(0, 1), finding(1, 2), finding(3, 3)]
    })

    expect(filesWithFindings(run).map((file) => [file.path, file.pair, file.findings.map((item) => item.region.startLine)])).toStrictEqual([
      ["a.c", 0, [1, 2]],
      ["c.c", 2, [3]]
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

    expect(filesWithFindings(run)).toStrictEqual([{ path: "a.c", pair: 0, from: "old/a.c", findings: run.findings }])
  })

  it("差分では、どの組にも無いファイルを、側を添えて1つの文書として挙げる", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c"],
      statuses: ["added", "unchanged"],
      findings: [finding(1, 4)]
    })

    expect(filesWithFindings(run)).toStrictEqual([{ path: "b.c", artifact: 1, side: "after", findings: run.findings }])
  })

  it("差分で、変更前のファイルを複数の組が共有していれば、コピーでない組にまとめる", () => {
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
      artifacts: [...run.artifacts, { uri: "snapshot/after/b.c", originalPath: "b.c", encoding: "utf-8" }],
      findings: [...run.findings, { ...copy, guid: "copy", artifactIndex: 2 }],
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

describe("localTimeLabel", () => {
  it("現地時刻を分まで書く", () => {
    expect(localTimeLabel(new Date(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02 03:04")
  })
})

describe("affectsRunList", () => {
  it.each([
    ["", true],
    ["20261211T081300Z-0001", true],
    ["20261211T081300Z-0001/results.sarif", true],
    ["20261211T081300Z-0001/results.sarif.tmp", false],
    ["20261211T081300Z-0001/.work/findings/a.json", false],
    ["20261211T081300Z-0001/snapshot/results.sarif", false],
    ["20261211T081300Z-0001/results.sarif/x", false]
  ])("%sの変化で一覧を読み直すか: %s", (path, expected) => {
    expect(affectsRunList(path)).toBe(expected)
  })
})
