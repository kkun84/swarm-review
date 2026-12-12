import { assert, describe, expect, it } from "vitest"
import { parseFindings } from "./findings.ts"
import type { Manifest } from "./manifest.ts"

const criterion = { id: "naming", name: "命名", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json" }

const folder: Manifest = {
  runId: "20261211T081300Z-0001",
  kind: "folder",
  startTime: "2026-12-11T08:13:00.000Z",
  targets: ["src"],
  tool: { name: "swarm-review", version: "0.1.0" },
  criteria: [criterion],
  files: [
    { path: "src/a.c", snapshot: "snapshot/src/a.c", encoding: "utf-8" },
    { path: "src/b.c", snapshot: "snapshot/src/b.c", encoding: "utf-8" }
  ]
}

const diff: Manifest = {
  ...folder,
  kind: "diff",
  files: [
    { path: "m.c", snapshot: "snapshot/before/m.c", encoding: "utf-8", side: "before" },
    { path: "m.c", snapshot: "snapshot/after/m.c", encoding: "utf-8", side: "after" },
    { path: "new.c", snapshot: "snapshot/after/new.c", encoding: "utf-8", side: "after" }
  ],
  diff: {
    before: "v1",
    after: "v2",
    pairs: [
      { path: "m.c", status: "modified", before: 0, after: 1 },
      { path: "new.c", status: "added", before: null, after: 2 }
    ]
  }
}

const parse = (manifest: Manifest, findings: ReadonlyArray<unknown>, declared = "naming") =>
  parseFindings(manifest, criterion, JSON.stringify({ criterion: declared, findings }))

describe("parseFindings", () => {
  it("ファイルのパスを作業状態の添字にし、省略した項目に既定値を入れる", () => {
    expect(parse(folder, [{ file: "src/b.c", startLine: 3, message: "m" }])).toStrictEqual({
      ok: true,
      findings: [{ criterionId: "naming", level: "warning", message: "m", fileIndex: 1, region: { startLine: 3 } }]
    })
  })

  it("列の付いた位置と重要度を読む", () => {
    const result = parse(folder, [
      { file: "src/a.c", startLine: 3, startColumn: 2, endLine: 4, endColumn: 1, level: "error", message: "m" }
    ])

    assert(result.ok)
    expect(result.findings[0]).toMatchObject({
      level: "error",
      region: { startLine: 3, startColumn: 2, endLine: 4, endColumn: 1 }
    })
  })

  it("誤りを全部集めて返す", () => {
    expect(
      parse(folder, [
        { file: "nope.c", startLine: 1, message: "m" },
        { file: "src/a.c", startLine: 0, message: "m" },
        { file: "src/a.c", startLine: 1, message: "" },
        { file: "src/a.c", startLine: 1, message: "m", level: "fatal" },
        "text",
        { startLine: 1, message: "m" },
        { file: "src/a.c", side: "left", startLine: 1, message: "m" }
      ])
    ).toStrictEqual({
      ok: false,
      errors: [
        "findings[0].file: レビュー対象のファイルではありません(nope.c)",
        "findings[1].startLine: 1以上の整数ではありません",
        "findings[2].message: 空の文字列です",
        "findings[3].level: error、warning、noteのどれでもありません",
        "findings[4]: オブジェクトではありません",
        "findings[5].file: 文字列ではありません",
        "findings[6].side: before、afterのどれでもありません"
      ]
    })
  })

  it("別の観点の指摘ファイルを拒む", () => {
    expect(parse(folder, [], "other")).toStrictEqual({ ok: false, errors: ["criterion: namingであるべきところがotherです"] })
  })

  it("JSONでなければ拒む", () => {
    expect(parseFindings(folder, criterion, "{")).toMatchObject({ ok: false })
  })

  describe("差分レビュー", () => {
    it("両側にあるファイルはsideで選ぶ", () => {
      const result = parse(diff, [
        { file: "m.c", side: "before", startLine: 1, message: "m" },
        { file: "m.c", side: "after", startLine: 1, message: "m" }
      ])

      assert(result.ok)
      expect(result.findings.map((finding) => finding.fileIndex)).toStrictEqual([0, 1])
    })

    it("片側にしか無いファイルはsideを省ける", () => {
      const result = parse(diff, [{ file: "new.c", startLine: 1, message: "m" }])
      assert(result.ok)
      expect(result.findings[0]?.fileIndex).toBe(2)
    })

    it("両側にあるファイルでsideを省くと拒む", () => {
      expect(parse(diff, [{ file: "m.c", startLine: 1, message: "m" }])).toStrictEqual({
        ok: false,
        errors: ["findings[0].side: 変更前と変更後の両方があるので、beforeかafterを書いてください"]
      })
    })

    it("無い側を指すと拒む", () => {
      expect(parse(diff, [{ file: "new.c", side: "before", startLine: 1, message: "m" }])).toStrictEqual({
        ok: false,
        errors: ["findings[0].side: このファイルのbefore側はレビュー対象にありません"]
      })
    })
  })
})

describe("parseFindings の観点と指摘の形", () => {
  it("観点のIDが文字列でなく、指摘が配列でなければ、その場所を挙げて拒む", () => {
    expect(parseFindings(folder, criterion, JSON.stringify({ findings: [] }))).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^criterion: /u)]
    })
    expect(parseFindings(folder, criterion, JSON.stringify({ criterion: "naming", findings: "x" }))).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^findings: /u)]
    })
  })
})
