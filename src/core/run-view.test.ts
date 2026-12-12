import { describe, expect, it } from "vitest"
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
