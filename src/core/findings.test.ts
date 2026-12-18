import { assert, describe, expect, it } from "vitest"
import { outsideChangedLines, outsideSnapshot, parseFindings } from "./findings.ts"
import type { Manifest } from "./manifest.ts"

const criterion = { id: "naming", shortDescription: "命名", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl" }

const paths: Manifest = {
  runId: "20261211-081300-0001",
  kind: "paths",
  startTime: "2026-12-11T08:13:00.000Z",
  historyFolder: ".review-history",
  criteriaFolder: "review-criteria",
  targets: [{ path: "src", directory: true }],
  tool: { name: "reviewdesk", version: "0.1.0" },
  criteria: [criterion]
}

const diff: Manifest = {
  runId: paths.runId,
  kind: "diff",
  startTime: paths.startTime,
  historyFolder: paths.historyFolder,
  criteriaFolder: paths.criteriaFolder,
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
          ruleId: "naming",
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

describe("parseFindingsの修正案", () => {
  it("修正案の説明と置き換え後の行を読む", () => {
    const result = parse(paths, [{ file: "src/a.c", startLine: 3, message: "m", fix: { description: "消す", lines: [] } }])
    assert(result.ok)
    expect(result.findings[0]?.fix).toStrictEqual({ description: "消す", lines: [] })
  })

  it("説明の無い修正案と、改行を含む行は拒む", () => {
    expect(
      parse(paths, [
        { file: "src/a.c", startLine: 1, message: "m", fix: { lines: ["x"] } },
        { file: "src/a.c", startLine: 1, message: "m", fix: { description: "d", lines: ["x\ny"] } },
        { file: "src/a.c", startLine: 1, message: "m", fix: { description: "d", lines: "x" } }
      ])
    ).toStrictEqual({
      ok: false,
      errors: [
        "1行目.fix.description: 文字列ではありません",
        "2行目.fix.lines[0]: 1つの要素に改行があります。1行を1つの要素に書いてください",
        "3行目.fix.lines: 配列ではありません"
      ]
    })
  })
})

const outside = (region: Readonly<Record<string, number>>, fixLines?: ReadonlyArray<string>) => {
  const fix = fixLines === undefined ? {} : { fix: { description: "d", lines: fixLines } }
  const parsed = parse(paths, [{ file: "a.c", message: "m", ...fix, ...region }])
  assert(parsed.ok)

  return parsed.findings.flatMap((finding) => outsideSnapshot(finding, "a\nb\n"))
}

describe("outsideSnapshot", () => {
  it("スナップショットの中の位置と修正案は通す", () => {
    expect(outside({ startLine: 2 })).toStrictEqual([])
    expect(outside({ startLine: 2 }, [])).toStrictEqual([])
    expect(outside({ startLine: 1, startColumn: 1, endColumn: 2 })).toStrictEqual([])
  })

  it("スナップショットに無い行や列を指す指摘は、修正案の有無によらず拒む", () => {
    expect([
      outside({ startLine: 4 }),
      outside({ startLine: 1, startColumn: 3 }),
      outside({ startLine: 4, endLine: 5 }, ["x"])
    ]).toStrictEqual([
      ["findings/naming.jsonl: 1行目: a.cに、指摘の位置(4行目)がありません。行と列は、ファイルの行数と各行の長さの中に収めてください"],
      ["findings/naming.jsonl: 1行目: a.cに、指摘の位置(1行目)がありません。行と列は、ファイルの行数と各行の長さの中に収めてください"],
      ["findings/naming.jsonl: 1行目: a.cに、指摘の位置(4〜5行目)がありません。行と列は、ファイルの行数と各行の長さの中に収めてください"]
    ])
  })

  it("終わりの行がとても大きい範囲も、行を並べずに拒む", () => {
    expect(outside({ startLine: 2, endLine: 4_294_967_297 }, ["x"])).toStrictEqual([
      "findings/naming.jsonl: 1行目: a.cに、指摘の位置(2〜4294967297行目)がありません。行と列は、ファイルの行数と各行の長さの中に収めてください"
    ])
  })
})

describe("parseFindingsの誤り", () => {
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

  it("JSONとして読めない行は、行番号を挙げて拒み、他の行も検査する", () => {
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

describe("parseFindingsの行", () => {
  it("空のファイルは指摘の無い観点として読み、空の行とCRLFの改行を読み飛ばす", () => {
    expect(parseFindings(paths, criterion, "")).toStrictEqual({ ok: true, findings: [] })
    const result = parseFindings(paths, criterion, `\r\n${JSON.stringify({ file: "src/a.c", startLine: 1, message: "m" })}\r\n  \n`)
    assert(result.ok)
    expect(result.findings.map((finding) => finding.source)).toStrictEqual(["findings/naming.jsonl: 2行目"])
  })
})

describe("outsideChangedLines", () => {
  const changed = new Map([["a.c", [3, 4, 5]]])

  const outsideOf = (region: Readonly<Record<string, number>>) => {
    const parsed = parse(diff, [{ file: "a.c", message: "m", ...region }])
    assert(parsed.ok)

    return parsed.findings.flatMap((finding) => outsideChangedLines(changed, finding))
  }

  it("範囲の行が全て変更された行なら通し、次の行の1列目で終わる範囲は前の行までとみなす", () => {
    expect([outsideOf({ startLine: 3, endLine: 5 }), outsideOf({ startLine: 4, endLine: 6, endColumn: 1 })]).toStrictEqual([[], []])
  })

  it("範囲の一部だけが変更された行なら、外の行を続く行ごとにまとめて挙げる", () => {
    expect(outsideOf({ startLine: 1, endLine: 7 })).toStrictEqual([
      "findings/naming.jsonl: 1行目: a.cの1〜2、6〜7行目は変更された行ではありません。a.cで変更された行は3〜5行目です"
    ])
  })

  it("終わりの行がとても大きい範囲も、外の行を範囲で挙げる", () => {
    expect(outsideOf({ startLine: 4, endLine: 4_294_967_297 })).toStrictEqual([
      "findings/naming.jsonl: 1行目: a.cの6〜4294967297行目は変更された行ではありません。a.cで変更された行は3〜5行目です"
    ])
  })

  it("1行の範囲は、終わりの列が1でもその行を見る", () => {
    expect(outsideOf({ startLine: 2, endLine: 2, endColumn: 1 })).toStrictEqual([
      "findings/naming.jsonl: 1行目: a.cの2行目は変更された行ではありません。a.cで変更された行は3〜5行目です"
    ])
  })
})
