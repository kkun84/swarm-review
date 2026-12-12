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
      statement: "実行を結果ファイルに書いて読むと、元の実行と同じになる",
      authority: "docs/review-run-format.md「結果ファイルの例」と「SARIFの各項目の使い方」",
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
const RESULT: ReadonlyArray<Key> = ["runs", 0, "results", 0]
const RULE: ReadonlyArray<Key> = ["runs", 0, "tool", "driver", "rules", 0]
const ARTIFACT: ReadonlyArray<Key> = ["runs", 0, "artifacts", 0]
const REVIEW_RUN: ReadonlyArray<Key> = ["runs", 0, "properties", "reviewRun"]

const DIFF_LOCATION = (index: number, uriBaseId = "AFTER", uri = "a.c") => ({ uri, uriBaseId, index })

const modifiedDiff = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["modified"], findings: [] })

const renamedDiff = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["renamed"], findings: [] })

const edited = (run: Parameters<typeof renderSarif>[0], path: ReadonlyArray<Key>, replacement: unknown) =>
  parseSarif(JSON.stringify(setAt(sarifOf(run), path, replacement)))

const help = (replacement: unknown) => {
  const parsed = parseEdited([...RULE, "help"], replacement)
  assert(parsed.ok)

  return parsed.run.criteria[0]?.help
}

describe("toSarif", () => {
  it("SARIF 2.1.0の型に合う", () => {
    const log: Log = toSarif(sampleRun)
    expect(log.version).toBe("2.1.0")
  })

  it("指摘に観点の添字を書き、レビュー対象をanalysisTargetの役割のartifactにする", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming", "perf"],
      files: ["a.c", "b.c"],
      findings: [{ ...finding(1), criterion: 1 }]
    })

    const [sarifRun] = toSarif(run).runs
    expect(sarifRun?.results.map((result) => [result.ruleId, result.ruleIndex])).toStrictEqual([["perf", 1]])
    expect(sarifRun?.artifacts.map((artifact) => [artifact.location.uri, artifact.location.uriBaseId, artifact.roles])).toStrictEqual([
      ["a.c", "%SRCROOT%", ["analysisTarget"]],
      ["b.c", "%SRCROOT%", ["resultFile"]],
      ["src", "%SRCROOT%", ["analysisTarget"]]
    ])
  })

  it("パスは区切りごとにパーセントエンコードしてuriにする", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["src/lib/a b.ts", "日本語/ファイル.txt"],
      findings: []
    })

    expect(toSarif(run).runs[0]?.artifacts.map((artifact) => artifact.location.uri)).toStrictEqual([
      "src/lib/a%20b.ts",
      "%E6%97%A5%E6%9C%AC%E8%AA%9E/%E3%83%95%E3%82%A1%E3%82%A4%E3%83%AB.txt",
      "src"
    ])
  })

  it("観点ファイルをhelpに、終えていない観点をerrorの通知に書く", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })
    const [sarifRun] = toSarif(run).runs
    expect(sarifRun?.tool.driver.rules.map((rule) => rule.help)).toStrictEqual([
      {
        text: "観点 naming",
        markdown: "`````markdown\n# 観点 naming\n\n**太字**の説明\n\n````c\nif (a) {{ b }}\n````\n\n`````"
      },
      undefined
    ])
    expect(sarifRun?.invocations[0]?.toolExecutionNotifications).toStrictEqual([
      { level: "error", message: { text: "この観点のレビューを終えていません" }, associatedRule: { id: "naming", index: 0 } }
    ])
  })
})

describe("toSarif の差分", () => {
  it("差分の状態をoriginalUriBaseIdsに、変更の種類をrolesに、元の名前をpreviousに書く", () => {
    const diff = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c", "b.c", "c.c"],
      statuses: ["renamed", "modified", "unchanged"],
      findings: [finding(2), finding(0)]
    })

    const [sarifRun] = toSarif(diff).runs
    expect(sarifRun?.originalUriBaseIds).toStrictEqual({
      BEFORE: { description: { text: "v1.0" } },
      AFTER: { uri: "./", uriBaseId: "%SRCROOT%", description: { text: "作業ツリー" } }
    })
    expect(sarifRun?.artifacts.map((artifact) => [artifact.location.uriBaseId, artifact.location.uri, artifact.roles])).toStrictEqual([
      ["BEFORE", "old/a.c", undefined],
      ["AFTER", "a.c", ["analysisTarget", "renamed"]],
      ["BEFORE", "b.c", undefined],
      ["AFTER", "b.c", ["analysisTarget", "modified"]],
      ["AFTER", "c.c", ["resultFile", "unmodified"]]
    ])
    expect(sarifRun).not.toHaveProperty("versionControlProvenance")
    expect(sarifRun?.properties.reviewRun).toStrictEqual({
      formatVersion: 1,
      baseRevision: { repositoryUri: "https://github.com/example/app.git", revisionId: "1111111111111111111111111111111111111111" }
    })
    expect(sarifRun?.artifacts.map((artifact) => Object.hasOwn(artifact, "properties"))).toStrictEqual([false, true, false, false, false])
    expect(sarifRun?.artifacts[1]).toMatchObject({
      properties: { reviewRun: { previous: { uri: "old/a.c", uriBaseId: "BEFORE", index: 0 } } }
    })
  })
})

describe("parseSarif", () => {
  it("JSONでなければ理由を返す", () => {
    const parsed = parseSarif("{")
    assert(!parsed.ok)
    expect([parsed.newerFormat, parsed.reason.slice(0, "結果ファイル: ".length)]).toStrictEqual([false, "結果ファイル: "])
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
    expect(parseEdited([...LOCATION, "artifactLocation"], { uri: "src/app/main.c", uriBaseId: "%SRCROOT%", index: 9 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifactsの範囲の外です"
    })
  })

  it("artifactsとuriかuriBaseIdが違う指摘を拒む", () => {
    expect([
      parseEdited([...LOCATION, "artifactLocation"], { uri: "src/app/clean.c", uriBaseId: "%SRCROOT%", index: 0 }),
      parseEdited([...LOCATION, "artifactLocation"], { uri: "src/app/main.c", uriBaseId: "SRC", index: 0 })
    ]).toMatchObject([
      { ok: false, reason: "runs[0].results[0].locations[0].physicalLocation.artifactLocation: artifacts[0]とuriかuriBaseIdが違います" },
      { ok: false, reason: "runs[0].results[0].locations[0].physicalLocation.artifactLocation: artifacts[0]とuriかuriBaseIdが違います" }
    ])
  })

  it("中身の無いartifactを指す指摘を拒む", () => {
    expect(parseEdited([...LOCATION, "artifactLocation"], { uri: "src", uriBaseId: "%SRCROOT%", index: 2 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifacts[2]にcontents.textがありません"
    })
  })

  it.each([
    "../outside.c",
    "/abs/main.c",
    "file:///main.c",
    "src\\main.c",
    "src/./main.c",
    "src//main.c",
    "a%2Fb.c",
    "a%E3.c",
    "a.c?x",
    "a.c#x",
    "src/a:b.c"
  ])("ワークスペースの外を指しうるuri(%s)を拒む", (uri) => {
    expect(parseEdited(["runs", 0, "artifacts", 1, "location", "uri"], uri)).toStrictEqual({
      ok: false,
      reason: `runs[0].artifacts[1].location.uri: 相対パスを表すURIではありません(${uri})`,
      newerFormat: false
    })
  })

  it("uriはパーセントエンコードを戻して読み、:を含むファイル名も読む", () => {
    const run = toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["a b:c.ts"], findings: [] })
    const parsed = parseSarif(renderSarif(run))
    assert(parsed.ok)
    expect(parsed.run.artifacts.map((artifact) => artifact.path)).toStrictEqual(["a b:c.ts"])
  })
})

describe("parseSarif の指摘の位置と中身の検証", () => {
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
    const location = {
      physicalLocation: { artifactLocation: { uri: "src/app/main.c", uriBaseId: "%SRCROOT%", index: 0 }, region: { startLine: 1 } }
    }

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

  it("errorの通知が付いた観点だけを、終えていないと読む", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })
    const NOTIFICATION: ReadonlyArray<Key> = ["runs", 0, "invocations", 0, "toolExecutionNotifications", 0]

    const completed = (path: ReadonlyArray<Key>, replacement: unknown) => {
      const parsed = edited(run, path, replacement)
      assert(parsed.ok)

      return parsed.run.criteria.map((criterion) => criterion.completed)
    }

    expect([
      completed([...NOTIFICATION, "level"], "error"),
      completed([...NOTIFICATION, "level"], "warning"),
      completed([...NOTIFICATION, "level"], "none"),
      completed([...NOTIFICATION, "level"], DELETE),
      completed([...NOTIFICATION, "associatedRule"], DELETE)
    ]).toStrictEqual([
      [false, true],
      [true, true],
      [true, true],
      [true, true],
      [true, true]
    ])
  })

  it("rulesに無い観点を指す通知を拒む", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming"], files: ["a.c"], findings: [] })
    expect(edited(run, ["runs", 0, "invocations", 0, "toolExecutionNotifications", 0, "associatedRule", "id"], "other")).toMatchObject({
      ok: false,
      reason: "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule.id: tool.driver.rulesにありません(other)"
    })
  })

  it("helpが無ければ空の文字列に、markdownが無ければtextを、markdownのコードブロックはその中身を観点ファイルとして読む", () => {
    expect([
      help(DELETE),
      help({ text: "{{本文}}" }),
      help({ text: "本文", markdown: "**本文**" }),
      help({ text: "本文", markdown: "```markdown\n# {{本文}}\n```" }),
      help({ text: "本文", markdown: "```c\n本文\n```" }),
      help({ text: "本文", markdown: "````markdown\n本文\n```" }),
      help({ text: "本文", markdown: "```markdown\n本文\n````" })
    ]).toStrictEqual(["", "{本文}", "**本文**", "# {本文}", "```c\n本文\n```", "````markdown\n本文\n```", "```markdown\n本文\n````"])
  })

  it("レビュー対象を、analysisTargetの役割を持つartifactのうち他の対象の中に無いものから並べ替えて読む", () => {
    expect([parseSarif(renderSarif(sampleRun)), parseEdited(["runs", 0, "artifacts", 2, "roles"], DELETE)]).toMatchObject([
      { ok: true, run: { kind: "paths", targets: ["src"] } },
      { ok: true, run: { kind: "paths", targets: ["src/app/clean.c", "src/app/main.c"] } }
    ])
  })

  it("同じ場所を指すartifactsと、idの重複したrulesを拒む", () => {
    expect([
      parseEdited(["runs", 0, "artifacts", 1, "location", "uri"], "src/app/main.c"),
      parseEdited(["runs", 0, "artifacts", 1, "location", "uri"], "src/app/m%61in.c")
    ]).toMatchObject([
      { ok: false, reason: "runs[0].artifacts[1].location: 場所が重複しています(%SRCROOT%:src/app/main.c)" },
      { ok: false, reason: "runs[0].artifacts[1].location: 場所が重複しています(%SRCROOT%:src/app/main.c)" }
    ])

    expect(parseEdited(["runs", 0, "tool", "driver", "rules"], [{ id: "naming" }, { id: "naming" }])).toMatchObject({
      ok: false,
      reason: "runs[0].tool.driver.rules[1].id: idが重複しています(naming)"
    })
  })

  it("パスのレビューで、uriBaseIdが%SRCROOT%でないartifactを拒む", () => {
    expect(parseEdited(["runs", 0, "artifacts", 0, "location", "uriBaseId"], "AFTER")).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[0].location.uriBaseId: %SRCROOT%ではありません(AFTER)"
    })
  })

  it("ワークスペースそのものを指すartifactに中身があれば拒む", () => {
    expect(parseEdited(["runs", 0, "artifacts", 0, "location", "uri"], "./")).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[0].location.uri: ファイルを指していません"
    })
  })
})

describe("parseSarif の通知とoriginalUriBaseIdsの検証", () => {
  it.each([
    [["associatedRule"], "naming", "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule: オブジェクトではありません"],
    [["associatedRule", "id"], "", "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule.id: 空の文字列です"]
  ] as const)("errorの通知の%sが壊れていれば拒む", (keys, replacement, reason) => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming"], files: ["a.c"], findings: [] })
    expect(edited(run, ["runs", 0, "invocations", 0, "toolExecutionNotifications", 0, ...keys], replacement)).toMatchObject({
      ok: false,
      reason
    })
  })

  it("BEFOREの無いoriginalUriBaseIdsは、パスのレビューとして読む", () => {
    const parsed = parseEdited(["runs", 0, "originalUriBaseIds"], { SRC: { uri: "file:///work/" } })
    assert(parsed.ok)
    expect(parsed.run.kind).toBe("paths")
  })
})

describe("parseSarif の差分の検証", () => {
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

  it("差分で、変更前のファイルを指す指摘を拒む", () => {
    const diff = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c"],
      statuses: ["modified"],
      findings: [finding(0)]
    })

    expect(edited(diff, [...LOCATION, "artifactLocation"], DIFF_LOCATION(0, "BEFORE"))).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations: 差分のレビューでは、指摘は変更後のファイル(AFTER)にだけ付けます"
    })
  })

  it("差分で、uriBaseIdがBEFOREとAFTERのどちらでもないartifactを拒む", () => {
    expect(edited(modifiedDiff, ["runs", 0, "artifacts", 0, "location", "uriBaseId"], "%SRCROOT%")).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[0].location.uriBaseId: BEFOREかAFTERではありません(%SRCROOT%)"
    })
  })

  it("差分で、削除したファイルは組にせず、変更前のファイルとして読む", () => {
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
    expect([parsed.run.diff.pairs, parsed.run.artifacts.map((artifact) => [artifact.side, artifact.path])]).toStrictEqual([
      [{ status: "added", before: null, after: 0 }],
      [
        ["after", "a.c"],
        ["before", "b.c"]
      ]
    ])
  })
})

describe("parseSarif の差分の組", () => {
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
      before: {
        label: "v1.0",
        revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "1111111111111111111111111111111111111111" }
      },
      after: { workingTree: "", label: "作業ツリー" },
      pairs: [
        { status: "renamed", before: 0, after: 1 },
        { status: "copied", before: 2, after: 3 }
      ]
    })
    expect(parsed.run.artifacts.map((artifact) => [artifact.side, artifact.path])).toStrictEqual([
      ["before", "old/a.c"],
      ["after", "a.c"],
      ["before", "old/b.c"],
      ["after", "b.c"]
    ])
  })

  it("差分で、変更の種類を2つ以上持つartifactを拒む", () => {
    expect(edited(modifiedDiff, ["runs", 0, "artifacts", 1, "roles"], ["modified", "added"])).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[1].roles: deletedを持つか、added、modified、renamedのうち2つ以上を持っています"
    })
  })

  it("差分で、previousが無く、変更前に同じパスのファイルも無い変更を拒む", () => {
    const added = toRun({ kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["added"], findings: [] })
    expect(edited(added, ["runs", 0, "artifacts", 0, "roles"], ["modified"])).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[0].roles: modifiedなのに、previousも、変更前の同じパスのファイルもありません(a.c)"
    })
  })

  it("差分で、変更後のファイルを指すpreviousと、変更の種類の無いartifactのpreviousを拒む", () => {
    const PREVIOUS: ReadonlyArray<Key> = ["runs", 0, "artifacts", 1, "properties", "reviewRun", "previous"]
    expect([
      edited(renamedDiff, PREVIOUS, DIFF_LOCATION(1)),
      edited(renamedDiff, ["runs", 0, "artifacts", 1, "roles"], ["unmodified"])
    ]).toMatchObject([
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous: 変更前のファイルを指していません" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous: 変更の役割(roles)が無いファイルには書けません" }
    ])
  })

  it("差分で、deletedの付いた変更後のファイルを拒み、変更前のファイルのrolesは組に使わない", () => {
    expect(edited(modifiedDiff, ["runs", 0, "artifacts", 0, "roles"], ["modified"])).toStrictEqual(parseSarif(renderSarif(modifiedDiff)))
    expect(edited(modifiedDiff, ["runs", 0, "artifacts", 1, "roles"], ["deleted"])).toMatchObject({
      ok: false,
      reason: "runs[0].artifacts[1].roles: deletedを持つか、added、modified、renamedのうち2つ以上を持っています"
    })
  })
})

describe("parseSarif の差分の状態", () => {
  it("差分の状態のフォルダの./を、ワークスペースそのものとして読む", () => {
    expect(edited(renamedDiff, ["runs", 0, "originalUriBaseIds", "AFTER", "uri"], "./")).toMatchObject({
      ok: true,
      run: { diff: { after: { workingTree: "" } } }
    })
  })

  it("作業ツリーのフォルダが/で終わらないか、%SRCROOT%の外にあれば拒む", () => {
    expect([
      edited(renamedDiff, ["runs", 0, "originalUriBaseIds", "AFTER", "uri"], "v2"),
      edited(renamedDiff, ["runs", 0, "originalUriBaseIds", "AFTER", "uriBaseId"], "BEFORE")
    ]).toMatchObject([
      { ok: false, reason: "runs[0].originalUriBaseIds.AFTER.uri: /で終わるワークスペースの中のフォルダの相対パスではありません(v2)" },
      { ok: false, reason: "runs[0].originalUriBaseIds.AFTER.uriBaseId: %SRCROOT%ではありません" }
    ])
  })

  it("コミットかリビジョンの状態には、取り出したフォルダのuriを書かない", () => {
    const BEFORE: ReadonlyArray<Key> = ["runs", 0, "originalUriBaseIds", "BEFORE"]
    expect([
      edited(renamedDiff, BEFORE, { uri: "v1/", uriBaseId: "%SRCROOT%" }),
      edited(renamedDiff, [...BEFORE, "uriBaseId"], "%SRCROOT%")
    ]).toMatchObject([
      { ok: false, reason: "runs[0].originalUriBaseIds.BEFORE.uri: 変更前はコミットかリビジョンなので、フォルダのuriは書けません" },
      { ok: false, reason: "runs[0].originalUriBaseIds.BEFORE.uriBaseId: uriの無い時は書けません" }
    ])
    expect(edited(versionedDiff, ["runs", 0, "originalUriBaseIds", "AFTER", "uriBaseId"], "%SRCROOT%")).toMatchObject({
      ok: false,
      reason: "runs[0].originalUriBaseIds.AFTER.uriBaseId: uriの無い時は書けません"
    })
    expect(toSarif(versionedDiff).runs[0]?.originalUriBaseIds).toStrictEqual({
      BEFORE: { description: { text: "v1.0" } },
      AFTER: { description: { text: "main" } }
    })
  })
})

describe("toSarif の道具と、parseSarif の指摘の文", () => {
  it("道具の説明のページとして、リポジトリのURLをinformationUriに書く", () => {
    const run = toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["a.c"], findings: [] })
    expect(toSarif(run).runs[0]?.tool.driver.informationUri).toBe("https://github.com/kkun84/swarm-review")
  })

  it("指摘の文はtextだけに書き、{と}を{{と}}にする", () => {
    const run = { ...sampleRun, findings: sampleRun.findings.map((original) => ({ ...original, message: "if (a) { b }" })) }
    expect(toSarif(run).runs[0]?.results[0]?.message).toStrictEqual({ text: "if (a) {{ b }}" })
  })

  it("levelが無ければwarningにし、指摘の文はmarkdownを使わずtextから読む", () => {
    const withoutLevel = setAt(sarifOf(sampleRun), ["runs", 0, "results", 0, "level"], DELETE)
    const message = { text: "{0}の{{a}}は{1}}}", markdown: "**本文**", arguments: ["tmp", "{0}"] }
    const result = parseSarif(JSON.stringify(setAt(withoutLevel, ["runs", 0, "results", 0, "message"], message)))
    assert(result.ok)
    expect(result.run.findings[0]).toMatchObject({ level: "warning", message: "tmpの{a}は{0}}" })
  })

  it("置き場所に当てる要素の無い指摘の文を拒む", () => {
    expect([
      parseEdited(["runs", 0, "results", 0, "message"], { text: "{0}と{1}", arguments: ["a"] }),
      parseEdited(["runs", 0, "results", 0, "message"], { text: "{12}", arguments: ["a"] }),
      parseEdited(["runs", 0, "results", 0, "message"], { text: "{0}" })
    ]).toMatchObject([
      { ok: false, reason: "runs[0].results[0].message.arguments: {1}に当てる要素がありません" },
      { ok: false, reason: "runs[0].results[0].message.arguments: {12}に当てる要素がありません" },
      { ok: false, reason: "runs[0].results[0].message.arguments: {0}に当てる要素がありません" }
    ])
  })
})

describe("parseSarif の差分の変更前", () => {
  it("差分で、変更前のリビジョン(baseRevision)が無ければ拒む", () => {
    expect(edited(renamedDiff, ["runs", 0, "properties", "reviewRun", "baseRevision"], DELETE)).toMatchObject({
      ok: false,
      reason: "runs[0].properties.reviewRun.baseRevision: オブジェクトではありません"
    })
  })

  it("変更前の名前(description)が無いか空でも、リビジョンがあれば読む", () => {
    const labels = [DELETE, { text: "" }].map((description) => {
      const parsed = edited(renamedDiff, ["runs", 0, "originalUriBaseIds", "BEFORE", "description"], description)
      assert(parsed.ok)
      assert(parsed.run.kind === "diff")

      return parsed.run.diff.before.label
    })

    expect(labels).toStrictEqual([undefined, undefined])
  })
})

const REPOSITORY = "https://github.com/example/app.git"
const REVISION = "2222222222222222222222222222222222222222"
const BASE_REVISION = "1111111111111111111111111111111111111111"

const versionedDiff = toRun({
  kind: "diff",
  successful: true,
  criteria: ["naming"],
  files: ["a.c"],
  statuses: ["modified"],
  afterRevision: true,
  findings: []
})

const PROVENANCE: ReadonlyArray<Key> = ["runs", 0, "versionControlProvenance"]

describe("toSarif のanalysisTargetとversionControlProvenance", () => {
  it("パスのレビューでは、どれかの対象の中にあるファイルをanalysisTargetにする", () => {
    const run = toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["README.md", "src/app/main.c"], findings: [] })
    expect(toSarif(run).runs[0]?.artifacts.map((artifact) => [artifact.location.uri, artifact.roles])).toStrictEqual([
      ["README.md", ["analysisTarget"]],
      ["src/app/main.c", ["analysisTarget"]],
      ["src", ["analysisTarget"]]
    ])
  })

  it("変更後のリビジョンだけを書き、mappedToのuriBaseIdでAFTERに結び付ける", () => {
    expect(toSarif(versionedDiff).runs[0]?.versionControlProvenance).toStrictEqual([
      { repositoryUri: REPOSITORY, revisionId: REVISION, branch: "main", mappedTo: { uriBaseId: "AFTER" } }
    ])
  })

  it("変更前のリビジョンを、properties.reviewRun.baseRevisionに書いて読む", () => {
    const parsed = parseSarif(renderSarif(versionedDiff))

    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect([toSarif(versionedDiff).runs[0]?.properties.reviewRun, parsed.run.diff.before.revision]).toStrictEqual([
      { formatVersion: 1, baseRevision: { repositoryUri: REPOSITORY, revisionId: BASE_REVISION } },
      { repositoryUri: REPOSITORY, revisionId: BASE_REVISION }
    ])
  })

  it.each([
    ["main", "runs[0].properties.reviewRun.baseRevision: オブジェクトではありません"],
    [{ repositoryUri: "app" }, "runs[0].properties.reviewRun.baseRevision.repositoryUri: 絶対URIではありません(app)"],
    [{ repositoryUri: REPOSITORY }, "runs[0].properties.reviewRun.baseRevision.revisionId: 文字列ではありません"]
  ] as const)("baseRevisionが%sなら拒む", (replacement, reason) => {
    expect(edited(versionedDiff, ["runs", 0, "properties", "reviewRun", "baseRevision"], replacement)).toMatchObject({ ok: false, reason })
  })

  it("変更後のリビジョンと作業ツリーのフォルダは、どちらか一方だけを読む", () => {
    expect([
      edited(versionedDiff, PROVENANCE, []),
      edited(versionedDiff, ["runs", 0, "originalUriBaseIds", "AFTER"], { uri: "./", uriBaseId: "%SRCROOT%" })
    ]).toMatchObject([
      { ok: false, reason: "runs[0].originalUriBaseIds.AFTER.uri: 変更後のリビジョンが無い時は、作業ツリーのフォルダをuriに書きます" },
      { ok: false, reason: "runs[0].versionControlProvenance: 変更後が作業ツリーの時は書けません" }
    ])
  })

  it.each([
    [
      [0, "mappedTo", "uriBaseId"],
      "BEFORE",
      "runs[0].versionControlProvenance[0].mappedTo: uriBaseIdがAFTERで、uriの無いものではありません"
    ],
    [[0, "mappedTo", "uri"], "sub/", "runs[0].versionControlProvenance[0].mappedTo: uriBaseIdがAFTERで、uriの無いものではありません"],
    [[0, "mappedTo"], DELETE, "runs[0].versionControlProvenance[0].mappedTo: オブジェクトではありません"],
    [[0], "main", "runs[0].versionControlProvenance[0]: オブジェクトではありません"],
    [
      [0, "repositoryUri"],
      "git@github.com:example/app.git",
      "runs[0].versionControlProvenance[0].repositoryUri: 絶対URIではありません(git@github.com:example/app.git)"
    ],
    [[0, "revisionId"], "", "runs[0].versionControlProvenance[0].revisionId: 空の文字列です"],
    [[0, "branch"], 1, "runs[0].versionControlProvenance[0].branch: 文字列ではありません"],
    [
      [1],
      { repositoryUri: REPOSITORY, revisionId: REVISION, mappedTo: { uriBaseId: "AFTER" } },
      "runs[0].versionControlProvenance: 要素は変更後のリビジョンの1つだけです"
    ],
    [[], {}, "runs[0].versionControlProvenance: 配列ではありません"]
  ] as const)("%sが%sなら拒む", (keys, replacement, reason) => {
    expect(edited(versionedDiff, [...PROVENANCE, ...keys], replacement)).toMatchObject({ ok: false, reason })
  })
})

const jsonPath = (path: ReadonlyArray<Key>): string =>
  path.map((key, at) => (typeof key === "number" ? `[${key}]` : at === 0 ? key : `.${key}`)).join("")

describe("parseSarif の誤りの場所", () => {
  const broken: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]> = [
    [["runs", 0, "tool"], DELETE],
    [["runs", 0, "tool", "driver"], DELETE],
    [["runs", 0, "tool", "driver", "name"], DELETE],
    [["runs", 0, "tool", "driver", "version"], 1],
    [["runs", 0, "tool", "driver", "rules"], "naming"],
    [[...RULE, "id"], DELETE],
    [[...RULE, "name"], 1],
    [[...RULE, "help"], "観点"],
    [[...RULE, "help", "text"], DELETE],
    [[...RULE, "help", "markdown"], 1],
    [["runs", 0, "invocations"], DELETE],
    [["runs", 0, "invocations", 0], DELETE],
    [["runs", 0, "invocations", 0, "startTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "endTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "executionSuccessful"], "yes"],
    [["runs", 0, "invocations", 0, "toolExecutionNotifications"], "naming"],
    [[...ARTIFACT, "location"], DELETE],
    [[...ARTIFACT, "location", "uri"], DELETE],
    [[...ARTIFACT, "location", "uriBaseId"], DELETE],
    [[...ARTIFACT, "roles"], "analysisTarget"],
    [[...ARTIFACT, "contents"], "text"],
    [[...ARTIFACT, "contents", "text"], 1],
    [[...RESULT, "ruleId"], DELETE],
    [[...RESULT, "message"], DELETE],
    [[...RESULT, "level"], "fatal"],
    [[...RESULT, "message", "arguments"], "a"],
    [[...RESULT, "locations", 0], "x"],
    [[...LOCATION, "artifactLocation"], DELETE],
    [[...LOCATION, "artifactLocation", "uri"], DELETE],
    [[...LOCATION, "artifactLocation", "uriBaseId"], DELETE],
    [[...LOCATION, "artifactLocation", "index"], "0"],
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

  const BASES: ReadonlyArray<Key> = ["runs", 0, "originalUriBaseIds"]

  const brokenDiff: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]> = [
    [[...BASES, "BEFORE"], "v1/"],
    [[...BASES, "AFTER"], DELETE],
    [[...BASES, "AFTER", "uri"], 1],
    [[...BASES, "AFTER", "uri"], "v2"],
    [[...BASES, "AFTER", "uri"], "../v2/"],
    [[...BASES, "AFTER", "uriBaseId"], DELETE],
    [[...BASES, "BEFORE", "uri"], "v1/"],
    [[...BASES, "BEFORE", "uriBaseId"], "%SRCROOT%"],
    [[...BASES, "BEFORE", "description", "text"], 1],
    [["runs", 0, "properties", "reviewRun", "baseRevision", "revisionId"], DELETE],
    [[...BASES, "AFTER", "description"], "作業ツリー"],
    [[...BASES, "AFTER", "description", "text"], 1],
    [
      ["runs", 0, "artifacts", 1, "roles"],
      ["modified", "renamed"]
    ],
    [["runs", 0, "artifacts", 1, "properties", "reviewRun", "previous", "index"], 9]
  ]

  it.each(brokenDiff.map(([path, replacement]) => [jsonPath(path), path, replacement] as const))(
    "差分の%sが壊れていれば、その場所を理由の先頭に書く",
    (name, path, replacement) => {
      const parsed = edited(renamedDiff, path, replacement)
      assert(!parsed.ok)
      expect(parsed.reason.slice(0, name.length + 2)).toBe(`${name}: `)
    }
  )
})

describe("parseSarif のguidの大文字とツールのバージョン", () => {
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

  it("ツールのバージョンが無ければ空の文字列にし、書き出す時はSARIFのスキーマを示す", () => {
    const parsed = parseEdited(["runs", 0, "tool", "driver", "version"], DELETE)
    assert(parsed.ok)
    expect(parsed.run.tool.version).toBe("")
    expect(sarifOf(sampleRun)).toMatchObject({ $schema: "https://json.schemastore.org/sarif-2.1.0.json" })
  })
})
