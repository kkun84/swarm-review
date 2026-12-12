import { assert, describe, expect, it } from "vitest"
import { parseFindings } from "./findings.ts"
import type { Manifest } from "./manifest.ts"

const criterion = { id: "naming", name: "命名", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl" }

const paths: Manifest = {
  runId: "20261211T081300Z-0001",
  kind: "paths",
  startTime: "2026-12-11T08:13:00.000Z",
  historyFolder: ".review-history",
  targets: [{ path: "src", directory: true }],
  tool: { name: "swarm-review", version: "0.1.0" },
  criteria: [criterion]
}

const diff: Manifest = {
  runId: paths.runId,
  kind: "diff",
  startTime: paths.startTime,
  historyFolder: paths.historyFolder,
  tool: paths.tool,
  criteria: paths.criteria
}

const lines = (findings: ReadonlyArray<unknown>): string => findings.map((finding) => `${JSON.stringify(finding)}\n`).join("")

const parse = (manifest: Manifest, findings: ReadonlyArray<unknown>) => parseFindings(manifest, criterion, lines(findings))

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
          source: "findings/naming.jsonl: 1行目"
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
        { startLine: 1, message: "m" }
      ])
    ).toStrictEqual({
      ok: false,
      errors: [
        "1行目.file: ファイルを相対パスで書いてください(C:/outside.c)",
        "2行目.file: ファイルを相対パスで書いてください(src/..)",
        "3行目.startLine: 1以上の整数ではありません",
        "4行目.message: 空の文字列です",
        "5行目.level: error、warning、noteのどれでもありません",
        "6行目: オブジェクトではありません",
        "7行目.file: 文字列ではありません"
      ]
    })
  })

  it("JSONとして読めない行は、行番号を挙げて拒み、ほかの行も検査する", () => {
    expect(parseFindings(paths, criterion, `{\n${JSON.stringify({ file: "src/a.c", startLine: 0, message: "m" })}\n`)).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^1行目: JSONとして読めません/u), "2行目.startLine: 1以上の整数ではありません"]
    })
  })

  it("差分のレビューでは、指摘を変更後の状態のファイルに付ける", () => {
    const result = parse(diff, [{ file: "m.c", startLine: 1, message: "m" }])
    assert(result.ok)
    expect(result.findings.map((finding) => finding.location)).toStrictEqual([{ side: "after", path: "m.c" }])
  })
})

describe("parseFindings の行", () => {
  it("空のファイルは指摘の無い観点として読み、空の行とCRLFの改行を読み飛ばす", () => {
    expect(parseFindings(paths, criterion, "")).toStrictEqual({ ok: true, findings: [] })
    const result = parseFindings(paths, criterion, `\r\n${JSON.stringify({ file: "src/a.c", startLine: 1, message: "m" })}\r\n  \n`)
    assert(result.ok)
    expect(result.findings.map((finding) => finding.source)).toStrictEqual(["findings/naming.jsonl: 2行目"])
  })
})
