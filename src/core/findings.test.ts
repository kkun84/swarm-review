import { assert, describe, expect, it } from "vitest"
import { parseFindings } from "./findings.ts"
import type { Manifest } from "./manifest.ts"

const criterion = { id: "naming", name: "命名", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json" }

const paths: Manifest = {
  runId: "20261211T081300Z-0001",
  kind: "paths",
  startTime: "2026-12-11T08:13:00.000Z",
  targets: ["src"],
  tool: { name: "swarm-review", version: "0.1.0" },
  criteria: [criterion]
}

const diff: Manifest = {
  runId: paths.runId,
  kind: "diff",
  startTime: paths.startTime,
  tool: paths.tool,
  criteria: paths.criteria
}

const parse = (manifest: Manifest, findings: ReadonlyArray<unknown>, declared = "naming") =>
  parseFindings(manifest, criterion, JSON.stringify({ criterion: declared, findings }))

describe("parseFindings", () => {
  it("ファイルの場所と出どころを記録し、省略した項目に既定値を入れる", () => {
    expect(parse(paths, [{ file: "src/b.c", startLine: 3, message: "m" }])).toStrictEqual({
      ok: true,
      findings: [
        {
          criterionId: "naming",
          level: "warning",
          message: "m",
          location: { side: undefined, path: "src/b.c" },
          region: { startLine: 3 },
          source: ".work/findings/naming.json: findings[0]"
        }
      ]
    })
  })

  it("レビューの対象の外のファイルにも指摘を付けられる", () => {
    const result = parse(paths, [{ file: "lib/other.c", startLine: 1, message: "m" }])
    assert(result.ok)
    expect(result.findings[0]?.location).toStrictEqual({ side: undefined, path: "lib/other.c" })
  })

  it("パスの書き方の揺れを揃える", () => {
    const result = parse(paths, [{ file: "./src\\a.c", startLine: 1, message: "m" }])
    assert(result.ok)
    expect(result.findings[0]?.location.path).toBe("src/a.c")
  })

  it("列の付いた位置と重要度を読む", () => {
    const result = parse(paths, [{ file: "src/a.c", startLine: 3, startColumn: 2, endLine: 4, endColumn: 1, level: "error", message: "m" }])
    assert(result.ok)
    expect(result.findings[0]).toMatchObject({
      level: "error",
      region: { startLine: 3, startColumn: 2, endLine: 4, endColumn: 1 }
    })
  })
})

describe("parseFindings の誤り", () => {
  it("誤りを全部集めて返す", () => {
    expect(
      parse(paths, [
        { file: "C:/outside.c", startLine: 1, message: "m" },
        { file: "src/..", startLine: 1, message: "m" },
        { file: "src/a.c", startLine: 0, message: "m" },
        { file: "src/a.c", startLine: 1, message: "" },
        { file: "src/a.c", startLine: 1, message: "m", level: "fatal" },
        "text",
        { startLine: 1, message: "m" },
        { file: "src/a.c", side: "after", startLine: 1, message: "m" }
      ])
    ).toStrictEqual({
      ok: false,
      errors: [
        "findings[0].file: ファイルを相対パスで書いてください(C:/outside.c)",
        "findings[1].file: ファイルを相対パスで書いてください(src/..)",
        "findings[2].startLine: 1以上の整数ではありません",
        "findings[3].message: 空の文字列です",
        "findings[4].level: error、warning、noteのどれでもありません",
        "findings[5]: オブジェクトではありません",
        "findings[6].file: 文字列ではありません",
        "findings[7].side: 差分のレビューでだけ書けます"
      ]
    })
  })

  it("別の観点の指摘ファイルを拒む", () => {
    expect(parse(paths, [], "other")).toStrictEqual({ ok: false, errors: ["criterion: namingであるべきところがotherです"] })
  })

  it("JSONでなければ拒む", () => {
    expect(parseFindings(paths, criterion, "{")).toMatchObject({ ok: false })
  })

  describe("差分レビュー", () => {
    it("sideで変更前か変更後を選び、省けば変更後になる", () => {
      const result = parse(diff, [
        { file: "m.c", side: "before", startLine: 1, message: "m" },
        { file: "m.c", side: "after", startLine: 1, message: "m" },
        { file: "m.c", startLine: 1, message: "m" }
      ])

      assert(result.ok)
      expect(result.findings.map((finding) => finding.location.side)).toStrictEqual(["before", "after", "after"])
    })

    it("知らないsideを拒む", () => {
      expect(parse(diff, [{ file: "m.c", side: "left", startLine: 1, message: "m" }])).toStrictEqual({
        ok: false,
        errors: ["findings[0].side: before、afterのどれでもありません"]
      })
    })
  })
})

describe("parseFindings の観点と指摘の形", () => {
  it("観点のIDが文字列でなく、指摘が配列でなければ、その場所を挙げて拒む", () => {
    expect(parseFindings(paths, criterion, JSON.stringify({ findings: [] }))).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^criterion: /u)]
    })
    expect(parseFindings(paths, criterion, JSON.stringify({ criterion: "naming", findings: "x" }))).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^findings: /u)]
    })
  })
})
