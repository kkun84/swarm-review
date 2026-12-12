import { differs, pass, violation } from "@tanstack/oracles"
import type { Log } from "sarif"
import { assert, describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { rawRun, sampleRun, toRun } from "../layers/test/runs.ts"
import { isObject } from "./json-reader.ts"
import { parseSarif } from "./parse-run.ts"
import { renderSarif, toSarif } from "./review-run.ts"

oracleProperty(
  {
    id: "sarif/round-trip",
    law: {
      statement: "実行をresults.sarifに書いて読むと、元の実行と同じになる",
      authority: "docs/review-run-format.md「results.sarifの例」と「SARIFの各項目の使い方」",
      limits: "他のツールが書いたSARIF(独自項目の無いもの、resultsの並びが違うもの)を読めることは確かめない"
    },
    owns: ["src/core/review-run.ts#renderSarif", "src/core/parse-run.ts#parseSarif"],
    histories: {
      arbitrary: rawRun,
      runs: 150,
      fixedSeeds: [11, 12],
      states: ["diff", "no-findings", "partial-region"],
      constructed: [
        { name: "差分", enters: ["diff"], build: (raw) => ({ ...raw, kind: "diff" as const }) },
        { name: "指摘なし", enters: ["no-findings"], build: (raw) => ({ ...raw, findings: [] }) },
        {
          name: "行だけの位置",
          enters: ["partial-region"],
          build: (raw) => ({
            ...raw,
            statuses: ["modified", "modified", "modified", "modified"],
            findings: [
              {
                criterion: 0,
                file: 0,
                level: "note" as const,
                message: "変数名が役割を表していない。",
                startLine: 3,
                lines: 0,
                startColumn: undefined,
                width: undefined
              }
            ]
          })
        }
      ]
    },
    resolve: toRun,
    model: (run) => ({ ok: true, run }),
    driver: (run, observe) => {
      if (run.kind === "diff") observe("reach", "diff")
      if (run.findings.length === 0) observe("reach", "no-findings")
      if (run.findings.some((finding) => finding.region.startColumn === undefined)) observe("reach", "partial-region")
      observeOutcome(observe, "parsed", () => parseSarif(renderSarif(run)))
    },
    check: (_run, observations, expected) => {
      const parsed = observations.find((entry) => entry.checkpoint === "parsed")?.value
      if (parsed === undefined) {
        return violation("parsed", "読み込みの結果がありません", "round trip")
      }
      return differs("parsed", "round trip", parsed, expected) ?? pass
    }
  },
  [
    {
      name: "指摘の観点を取り違えた答え",
      law: "round trip",
      history: { constructed: "行だけの位置" },
      corrupt: (trace, run) =>
        trace.map((entry) =>
          entry.checkpoint === "parsed"
            ? {
                ...entry,
                value: { ok: true, run: { ...run, findings: run.findings.map((finding) => ({ ...finding, criterionId: "other" })) } }
              }
            : entry
        )
    },
    {
      name: "差分の対応を落とした答え",
      law: "round trip",
      history: { constructed: "差分" },
      corrupt: (trace, run) => {
        const withoutDiff = run.kind === "diff" ? { ...run, diff: { ...run.diff, pairs: [] } } : run
        return trace.map((entry) => (entry.checkpoint === "parsed" ? { ...entry, value: { ok: true, run: withoutDiff } } : entry))
      }
    }
  ]
)

const DELETE = Symbol("delete")
type Key = string | number

const setAt = (value: unknown, path: ReadonlyArray<Key>, replacement: unknown): unknown => {
  const [key, ...rest] = path
  if (key === undefined) {
    return replacement
  }
  if (Array.isArray(value) && typeof key === "number") {
    const copy: Array<unknown> = value.slice()
    copy[key] = setAt(copy[key], rest, replacement)
    return copy
  }
  if (isObject(value) && typeof key === "string") {
    const next = setAt(value[key], rest, replacement)
    const { [key]: _removed, ...others } = value
    return next === DELETE ? others : { ...others, [key]: next }
  }
  return value
}

const sarifOf = (run: Parameters<typeof renderSarif>[0]): unknown => {
  const parsed: unknown = JSON.parse(renderSarif(run))
  return parsed
}

const parseEdited = (path: ReadonlyArray<Key>, replacement: unknown) =>
  parseSarif(JSON.stringify(setAt(sarifOf(sampleRun), path, replacement)))

const finding = (file: number) => ({
  criterion: 0,
  file,
  level: "warning" as const,
  message: "m",
  startLine: 1,
  lines: 0,
  startColumn: undefined,
  width: undefined
})

const LOCATION: ReadonlyArray<Key> = ["runs", 0, "results", 0, "locations", 0, "physicalLocation"]

describe("toSarif", () => {
  it("SARIF 2.1.0の型に合う", () => {
    const log: Log = toSarif(sampleRun)
    expect(log.version).toBe("2.1.0")
  })

  it("指摘に観点の添字を、ファイルにレビュー対象の役割を書く", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming", "perf"],
      files: ["a.c"],
      findings: [{ ...finding(0), criterion: 1 }]
    })
    const [sarifRun] = toSarif(run).runs
    expect(sarifRun?.results.map((result) => [result.ruleId, result.ruleIndex])).toStrictEqual([["perf", 1]])
    expect(sarifRun?.artifacts.map((artifact) => artifact.roles)).toStrictEqual([["analysisTarget"]])
  })
})

describe("parseSarif", () => {
  it("JSONでなければ理由を返す", () => {
    const parsed = parseSarif("{")
    assert(!parsed.ok)
    expect([parsed.newerFormat, parsed.reason.slice(0, "results.sarif: ".length)]).toStrictEqual([false, "results.sarif: "])
  })

  it("新しい形式は、新しいと分かる理由を返す", () => {
    expect(parseEdited(["runs", 0, "properties", "reviewRun"], { formatVersion: 2 })).toStrictEqual({
      ok: false,
      reason: "新しい形式です(formatVersion 2)",
      newerFormat: true
    })
  })

  it("formatVersionの無いSARIFを拒む", () => {
    expect(parseEdited(["runs", 0, "properties", "reviewRun", "formatVersion"], DELETE)).toMatchObject({ ok: false, newerFormat: false })
  })

  it("versionが2.1.0でなければ拒む", () => {
    expect(parseEdited(["version"], "2.0.0")).toMatchObject({ ok: false, reason: "version: 2.1.0ではありません" })
  })

  it("runsが1つでなければ拒む", () => {
    const log = sarifOf(sampleRun)
    assert(isObject(log))
    assert(Array.isArray(log["runs"]))
    const runs: ReadonlyArray<unknown> = log["runs"]
    expect(parseSarif(JSON.stringify(setAt(log, ["runs"], runs.concat(runs))))).toMatchObject({
      ok: false,
      reason: "runs: 要素が1つではありません"
    })
  })

  it("guidの無い指摘を拒む", () => {
    expect(parseEdited(["runs", 0, "results", 0, "guid"], DELETE)).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].guid: 文字列ではありません"
    })
  })
})

describe("parseSarif の指摘の検証", () => {
  it("artifactsの範囲の外を指す指摘を拒む", () => {
    expect(parseEdited([...LOCATION, "artifactLocation"], { uri: "snapshot/src/app/main.c", index: 9 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifactsの範囲の外です"
    })
  })

  it("artifactsとuriが一致しない指摘を拒む", () => {
    expect(parseEdited([...LOCATION, "artifactLocation"], { uri: "snapshot/src/app/clean.c", index: 0 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri: artifacts[0]のuriと一致しません"
    })
  })

  it.each(["../outside.c", "/abs/main.c", "file:///main.c", "snapshot\\main.c", "snapshot/./main.c"])(
    "実行ディレクトリの外を指しうるuri(%s)を拒む",
    (uri) => {
      expect(parseEdited(["runs", 0, "artifacts", 1, "location"], { uri })).toStrictEqual({
        ok: false,
        reason: `runs[0].artifacts[1].location.uri: 実行ディレクトリの中を指す相対パスではありません(${uri})`,
        newerFormat: false
      })
    }
  )

  it("開始が終了より後ろの範囲を拒む", () => {
    expect(parseEdited([...LOCATION, "region"], { startLine: 5, endLine: 4 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.region: 終了行が開始行より前です"
    })
    expect(parseEdited([...LOCATION, "region"], { startLine: 5, startColumn: 9, endColumn: 3 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.region: 終了列が開始列より前です"
    })
  })

  it("0行目を拒む", () => {
    expect(parseEdited([...LOCATION, "region"], { startLine: 0 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.region.startLine: 1以上の整数ではありません"
    })
  })

  it("rulesに無い観点の指摘を拒む", () => {
    expect(parseEdited(["runs", 0, "results", 0, "ruleId"], "other")).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].ruleId: tool.driver.rulesにありません(other)"
    })
  })

  it("UUIDでないguidと、重複したguidを拒む", () => {
    expect(parseEdited(["runs", 0, "results", 0, "guid"], "g0")).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].guid: UUIDではありません(g0)"
    })
    const twice = { ...sampleRun, findings: [...sampleRun.findings, ...sampleRun.findings] }
    expect(parseSarif(renderSarif(twice))).toMatchObject({
      ok: false,
      reason: "runs[0].results[1].guid: guidが重複しています(00000000-0000-4000-8000-000000000000)"
    })
  })

  it("前後に余分な文字の付いたguidを拒む", () => {
    const guid = "00000000-0000-4000-8000-000000000000"
    expect([
      parseEdited(["runs", 0, "results", 0, "guid"], `x${guid}`),
      parseEdited(["runs", 0, "results", 0, "guid"], `${guid}0`)
    ]).toMatchObject([
      { ok: false, reason: `runs[0].results[0].guid: UUIDではありません(x${guid})` },
      { ok: false, reason: `runs[0].results[0].guid: UUIDではありません(${guid}0)` }
    ])
  })

  it("locationsが1つでない指摘を拒む", () => {
    const location = { physicalLocation: { artifactLocation: { uri: "snapshot/src/app/main.c", index: 0 }, region: { startLine: 1 } } }
    expect(parseEdited(["runs", 0, "results", 0, "locations"], [location, location])).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations: 要素が1つではありません"
    })
  })

  it("message.textの無い指摘を拒む", () => {
    expect(parseEdited(["runs", 0, "results", 0, "message"], { markdown: "本文" })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].message.text: 文字列ではありません"
    })
  })
})

describe("parseSarif の実行の検証", () => {
  it("columnKindがutf16CodeUnitsでなければ拒む", () => {
    expect(parseEdited(["runs", 0, "columnKind"], "unicodeCodePoints")).toMatchObject({
      ok: false,
      reason: "runs[0].columnKind: utf16CodeUnitsではありません"
    })
  })

  it("知らない文字コードのartifactを拒む", () => {
    expect(parseEdited(["runs", 0, "artifacts", 0, "encoding"], "utf-7")).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[0].encoding: 知らない文字コードです(utf-7)"
    })
  })

  it("encodingが無ければUTF-8、観点のcompletedが無ければ完了として読む", () => {
    const withoutEncoding = setAt(sarifOf(sampleRun), ["runs", 0, "artifacts", 0, "encoding"], DELETE)
    const log = setAt(withoutEncoding, ["runs", 0, "tool", "driver", "rules", 0, "properties", "reviewRun", "completed"], DELETE)
    const result = parseSarif(JSON.stringify(log))
    assert(result.ok)
    expect([result.run.artifacts[0]?.encoding, result.run.criteria[0]?.completed]).toStrictEqual(["utf-8", true])
  })

  it("uriの重複したartifactsと、idの重複したrulesを拒む", () => {
    expect(parseEdited(["runs", 0, "artifacts", 1, "location", "uri"], "snapshot/src/app/main.c")).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[1].location.uri: uriが重複しています(snapshot/src/app/main.c)"
    })
    const rules = [
      { id: "naming", properties: { reviewRun: { criteriaSnapshot: "criteria/a.md" } } },
      { id: "naming", properties: { reviewRun: { criteriaSnapshot: "criteria/b.md" } } }
    ]
    expect(parseEdited(["runs", 0, "tool", "driver", "rules"], rules)).toMatchObject({
      ok: false,
      reason: "runs[0].tool.driver.rules[1].id: idが重複しています(naming)"
    })
  })
})

describe("parseSarif の差分の検証", () => {
  it("差分で、変更前の側にsnapshot/before/でないartifactを指す対を拒む", () => {
    const diff = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["modified"], findings: [] })
    const log = setAt(sarifOf(diff), ["runs", 0, "properties", "reviewRun", "pairs", 0], { status: "modified", before: 1, after: 0 })
    expect(parseSarif(JSON.stringify(log))).toMatchObject({
      ok: false,
      reason: "runs[0].properties.reviewRun.pairs[0].before: artifacts[1]のuriがsnapshot/before/で始まりません"
    })
  })

  it("差分で、どの組にも無いファイルへの指摘を読む", () => {
    const diff = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c"],
      statuses: ["added", "unchanged"],
      findings: [finding(1)]
    })
    const parsed = parseSarif(renderSarif(diff))
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect([parsed.run.diff.pairs.length, parsed.run.findings[0]?.artifactIndex]).toStrictEqual([1, 1])
  })
})

describe("parseSarif の差分の指摘", () => {
  it("差分で、変更前のファイルを指す指摘を拒む", () => {
    const diff = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c"],
      statuses: ["modified"],
      findings: [finding(0)]
    })
    const log = setAt(sarifOf(diff), ["runs", 0, "results", 0, "locations", 0, "physicalLocation", "artifactLocation"], {
      uri: "snapshot/before/a.c",
      index: 0
    })
    expect(parseSarif(JSON.stringify(log))).toMatchObject({
      ok: false,
      reason: "runs[0].results[0]: 差分のレビューでは、指摘は変更後のファイル(snapshot/after/)にだけ付けます"
    })
  })

  it("差分で、snapshot/before/とsnapshot/after/の外のartifactを拒む", () => {
    const plain = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], findings: [] })
    expect(parseSarif(JSON.stringify(setAt(sarifOf(plain), ["runs", 0, "artifacts", 0, "location", "uri"], "snapshot/a.c")))).toMatchObject(
      {
        ok: false,
        reason: "runs[0].artifacts[0].location.uri: 差分のレビューでは、snapshot/before/かsnapshot/after/で始めてください"
      }
    )
  })

  it("差分で、同じ変更後のファイルを2つの組が指せば拒み、同じ変更前のファイルは共有を許す", () => {
    const diff = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["modified"], findings: [] })
    const pairs = (value: unknown) =>
      parseSarif(JSON.stringify(setAt(sarifOf(diff), ["runs", 0, "properties", "reviewRun", "pairs"], value)))
    expect(
      pairs([
        { status: "modified", before: 0, after: 1 },
        { status: "added", before: null, after: 1 }
      ])
    ).toMatchObject({ ok: false, reason: "runs[0].properties.reviewRun.pairs: 変更後のartifacts[1]が、2つ以上の組にあります" })
    expect(
      pairs([
        { status: "modified", before: 0, after: 1 },
        { status: "deleted", before: 0, after: null }
      ])
    ).toMatchObject({ ok: true })
  })

  it("差分で、名前を変えた組とコピーした組と、状態のラベルを読む", () => {
    const diff = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c"],
      statuses: ["renamed", "copied"],
      findings: []
    })
    const parsed = parseSarif(renderSarif(diff))
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect(parsed.run.diff).toStrictEqual({
      before: { path: "v1" },
      after: { path: "v2", label: "作業ツリー" },
      pairs: [
        { status: "renamed", before: 0, after: 1 },
        { status: "copied", before: 2, after: 3 }
      ]
    })
    expect(parsed.run.artifacts.map((artifact) => artifact.originalPath)).toStrictEqual(["old/a.c", "a.c", "old/b.c", "b.c"])
  })
})

describe("parseSarif の差分の組", () => {
  it("差分で、snapshot/before/が途中に現れるだけのartifactを拒む", () => {
    const plain = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], findings: [] })
    const log = setAt(sarifOf(plain), ["runs", 0, "artifacts", 0, "location", "uri"], "other/snapshot/after/a.c")
    expect(parseSarif(JSON.stringify(log))).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[0].location.uri: 差分のレビューでは、snapshot/before/かsnapshot/after/で始めてください"
    })
  })

  it("差分で、追加と削除の対を読み、変更後の側の有無が合わなければ拒む", () => {
    const diff = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c"],
      statuses: ["added", "deleted"],
      findings: []
    })
    const parsed = parseSarif(renderSarif(diff))
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect(parsed.run.diff.pairs.map((pair) => [pair.status, pair.before === null, pair.after === null])).toStrictEqual([
      ["added", true, false],
      ["deleted", false, true]
    ])
    const log = setAt(sarifOf(diff), ["runs", 0, "properties", "reviewRun", "pairs", 1, "status"], "modified")
    expect(parseSarif(JSON.stringify(log))).toMatchObject({
      ok: false,
      reason: "runs[0].properties.reviewRun.pairs[1]: statusがmodifiedなのにbeforeとafterの有無が合いません"
    })
  })

  it("差分の対応で、statusと側の有無が合わなければ拒む", () => {
    const diff = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["README.md"], findings: [] })
    const log = setAt(sarifOf(diff), ["runs", 0, "properties", "reviewRun", "pairs", 0, "status"], "modified")
    expect(parseSarif(JSON.stringify(log))).toMatchObject({
      ok: false,
      reason: "runs[0].properties.reviewRun.pairs[0]: statusがmodifiedなのにbeforeとafterの有無が合いません"
    })
  })

  it("levelとmarkdownが無ければ、warningとtextを使う", () => {
    const withoutLevel = setAt(sarifOf(sampleRun), ["runs", 0, "results", 0, "level"], DELETE)
    const result = parseSarif(JSON.stringify(setAt(withoutLevel, ["runs", 0, "results", 0, "message"], { text: "本文" })))
    assert(result.ok)
    expect(result.run.findings[0]).toMatchObject({ level: "warning", message: "本文" })
  })
})

const jsonPath = (path: ReadonlyArray<Key>): string =>
  path.map((key, at) => (typeof key === "number" ? `[${key}]` : at === 0 ? key : `.${key}`)).join("")

const RESULT: ReadonlyArray<Key> = ["runs", 0, "results", 0]
const RULE: ReadonlyArray<Key> = ["runs", 0, "tool", "driver", "rules", 0]
const ARTIFACT: ReadonlyArray<Key> = ["runs", 0, "artifacts", 0]
const REVIEW_RUN: ReadonlyArray<Key> = ["runs", 0, "properties", "reviewRun"]

describe("parseSarif の誤りの場所", () => {
  const broken: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]> = [
    [[...REVIEW_RUN, "kind"], "patch"],
    [[...REVIEW_RUN, "targets"], "src"],
    [["runs", 0, "tool"], DELETE],
    [["runs", 0, "tool", "driver"], DELETE],
    [["runs", 0, "tool", "driver", "name"], DELETE],
    [["runs", 0, "tool", "driver", "version"], 1],
    [["runs", 0, "tool", "driver", "rules"], "naming"],
    [[...RULE, "id"], DELETE],
    [[...RULE, "name"], 1],
    [[...RULE, "properties"], DELETE],
    [[...RULE, "properties", "reviewRun"], DELETE],
    [[...RULE, "properties", "reviewRun", "criteriaSnapshot"], DELETE],
    [[...RULE, "properties", "reviewRun", "completed"], "yes"],
    [["runs", 0, "invocations"], DELETE],
    [["runs", 0, "invocations", 0], DELETE],
    [["runs", 0, "invocations", 0, "startTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "endTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "executionSuccessful"], "yes"],
    [[...ARTIFACT, "location"], DELETE],
    [[...ARTIFACT, "properties", "reviewRun", "originalPath"], DELETE],
    [[...RESULT, "ruleId"], DELETE],
    [[...RESULT, "message"], DELETE],
    [[...RESULT, "level"], "fatal"],
    [[...RESULT, "message", "markdown"], 1],
    [[...ARTIFACT, "properties"], DELETE],
    [[...RESULT, "locations", 0], "x"],
    [[...LOCATION, "artifactLocation"], DELETE],
    [[...LOCATION, "artifactLocation", "uri"], DELETE],
    [[...LOCATION, "region", "startColumn"], "5"],
    [[...LOCATION, "region", "endLine"], "42"],
    [[...LOCATION, "region", "endColumn"], "9"],
    [[...RESULT, "locations"], []],
    [[...REVIEW_RUN, "formatVersion"], 0]
  ]

  it.each(broken.map(([path, replacement]) => [jsonPath(path), path, replacement] as const))(
    "%sが壊れていれば、その場所を理由の先頭に書く",
    (name, path, replacement) => {
      const parsed = parseEdited(path, replacement)
      assert(!parsed.ok)
      expect(parsed.reason.slice(0, name.length + 2)).toBe(`${name}: `)
    }
  )

  const diff = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["modified"], findings: [] })
  const brokenDiff: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]> = [
    [[...REVIEW_RUN, "before"], DELETE],
    [[...REVIEW_RUN, "before", "path"], 1],
    [[...REVIEW_RUN, "before", "label"], 1],
    [[...REVIEW_RUN, "after"], DELETE],
    [[...REVIEW_RUN, "after", "path"], DELETE],
    [[...REVIEW_RUN, "pairs", 0, "status"], "moved"],
    [[...REVIEW_RUN, "pairs", 0, "after"], 9]
  ]

  it.each(brokenDiff.map(([path, replacement]) => [jsonPath(path), path, replacement] as const))(
    "差分の%sが壊れていれば、その場所を理由の先頭に書く",
    (name, path, replacement) => {
      const parsed = parseSarif(JSON.stringify(setAt(sarifOf(diff), path, replacement)))
      assert(!parsed.ok)
      expect(parsed.reason.slice(0, name.length + 2)).toBe(`${name}: `)
    }
  )
})

describe("parseSarif のguidの大文字とツールの版", () => {
  it("guidの英字は大文字でも読み、大文字と小文字の違いだけのguidは重複として拒む", () => {
    const upper = "ABCDEF00-0000-4000-8000-000000000000"
    const [first] = sampleRun.findings
    assert(first !== undefined)
    expect(parseEdited(["runs", 0, "results", 0, "guid"], upper)).toMatchObject({ ok: true })
    const mixed = {
      ...sampleRun,
      findings: [
        { ...first, guid: upper },
        { ...first, guid: upper.toLowerCase() }
      ]
    }
    expect(parseSarif(renderSarif(mixed))).toMatchObject({
      ok: false,
      reason: `runs[0].results[1].guid: guidが重複しています(${upper.toLowerCase()})`
    })
  })

  it("ツールの版が無ければ空の文字列にし、書き出す時はSARIFのスキーマを示す", () => {
    const parsed = parseEdited(["runs", 0, "tool", "driver", "version"], DELETE)
    assert(parsed.ok)
    expect(parsed.run.tool.version).toBe("")
    expect(sarifOf(sampleRun)).toMatchObject({ $schema: "https://json.schemastore.org/sarif-2.1.0.json" })
  })
})
