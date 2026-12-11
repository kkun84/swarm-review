import { differs, oracleProperty, pass, violation } from "@tanstack/oracles"
import type { Log } from "sarif"
import { describe, expect, it } from "vitest"
import { observeOutcome } from "../layers/test/oracles.ts"
import { rawRun, sampleRun, toRun } from "../layers/test/runs.ts"
import { isObject } from "./json-reader.ts"
import { parseSarif } from "./parse-run.ts"
import { renderSarif, toSarif } from "./review-run.ts"

oracleProperty({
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
  },
  calibrations: [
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
        const { diff: _diff, ...withoutDiff } = run
        return trace.map((entry) => (entry.checkpoint === "parsed" ? { ...entry, value: { ok: true, run: withoutDiff } } : entry))
      }
    }
  ]
})

const DELETE = Symbol("delete")
type Key = string | number

/** JSONの値の、パスの場所を書き換えた写しを返す。`DELETE`なら消す。 */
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

/** 実行をSARIFのJSONにして読み直した値。 */
const sarifOf = (run: Parameters<typeof renderSarif>[0]): unknown => {
  const parsed: unknown = JSON.parse(renderSarif(run))
  return parsed
}

/** 正しいSARIFを1か所だけ変えて読む。 */
const parseEdited = (path: ReadonlyArray<Key>, replacement: unknown) =>
  parseSarif(JSON.stringify(setAt(sarifOf(sampleRun), path, replacement)))

const LOCATION: ReadonlyArray<Key> = ["runs", 0, "results", 0, "locations", 0, "physicalLocation"]

describe("toSarif", () => {
  it("SARIF 2.1.0の型に合う", () => {
    // 型の検査(pnpm typecheck)が、@types/sarifのLogに代入できることを確かめる。
    const log: Log = toSarif(sampleRun)
    expect(log.version).toBe("2.1.0")
  })
})

describe("parseSarif", () => {
  it("JSONでなければ理由を返す", () => {
    expect(parseSarif("{")).toMatchObject({ ok: false, newerFormat: false })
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
    const runs: ReadonlyArray<unknown> = isObject(log) && Array.isArray(log["runs"]) ? log["runs"] : []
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

  it("artifactsの範囲の外を指す指摘を拒む", () => {
    expect(parseEdited([...LOCATION, "artifactLocation"], { uri: "snapshot/src/app/main.c", index: 9 })).toMatchObject({
      ok: false,
      reason: "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifactsの範囲の外です"
    })
  })

  it("artifactsとuriが一致しない指摘を拒む", () => {
    expect(parseEdited([...LOCATION, "artifactLocation"], { uri: "snapshot/src/app/clean.c", index: 0 })).toMatchObject({ ok: false })
  })

  it.each(["../outside.c", "/abs/main.c", "file:///main.c", "snapshot\\main.c", "snapshot/./main.c"])(
    "実行ディレクトリの外を指しうるuri(%s)を拒む",
    (uri) => {
      expect(parseEdited(["runs", 0, "artifacts", 0, "location"], { uri })).toMatchObject({ ok: false })
    }
  )

  it("開始が終了より後ろの範囲を拒む", () => {
    expect(parseEdited([...LOCATION, "region"], { startLine: 5, endLine: 4 })).toMatchObject({ ok: false })
    expect(parseEdited([...LOCATION, "region"], { startLine: 5, startColumn: 9, endColumn: 3 })).toMatchObject({ ok: false })
  })

  it("0行目を拒む", () => {
    expect(parseEdited([...LOCATION, "region"], { startLine: 0 })).toMatchObject({ ok: false })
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
    expect(result.ok && result.run.findings[0]).toMatchObject({ level: "warning", message: "本文" })
  })
})
