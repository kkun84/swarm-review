import { differs, pass } from "@tanstack/oracles"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { fitRange, rangeToRegion, regionToRange, type EditorRange } from "./position.ts"

interface RawRange {
  readonly startLine: number
  readonly lines: number
  readonly startCharacter: number
  readonly width: number | undefined
}

const rawRange: fc.Arbitrary<RawRange> = fc.record({
  startLine: fc.nat(50),
  lines: fc.nat(3),
  startCharacter: fc.nat(40),
  width: fc.option(fc.nat(40), { nil: undefined })
})

const toRange = ({ startLine, lines, startCharacter, width }: RawRange): EditorRange => ({
  startLine,
  startCharacter,
  endLine: startLine + lines,
  endCharacter: width === undefined ? undefined : lines === 0 ? startCharacter + width : width
})

oracleProperty(
  {
    id: "position/round-trip",
    law: {
      statement: "エディタの範囲をSARIFのregionにして戻すと、元の範囲と同じになる",
      authority: "docs/review-run-format.md「SARIFの各項目の使い方」のregionとRangeの変換",
      limits: "regionからエディタの範囲への変換で、同じ範囲を表す別のregion(endLineを省いたもの)が同じに戻ることは確かめない"
    },
    owns: ["src/core/position.ts#rangeToRegion", "src/core/position.ts#regionToRange"],
    histories: {
      arbitrary: rawRange,
      runs: 200,
      fixedSeeds: [1, 2],
      states: ["whole-line", "multi-line", "first-column"],
      constructed: [
        { name: "行全体", enters: ["whole-line"], build: (raw) => ({ ...raw, startCharacter: 0, lines: 0, width: undefined }) },
        { name: "複数行", enters: ["multi-line"], build: (raw) => ({ ...raw, lines: 2, width: 3 }) },
        { name: "先頭の列から", enters: ["first-column"], build: (raw) => ({ ...raw, startCharacter: 0, lines: 0, width: 4 }) }
      ]
    },
    resolve: toRange,
    model: (range) => range,
    driver: (range, observe) => {
      if (range.startCharacter === 0 && range.endCharacter === undefined && range.endLine === range.startLine)
        observe("reach", "whole-line")

      if (range.endLine > range.startLine) observe("reach", "multi-line")

      if (range.startCharacter === 0 && range.endCharacter !== undefined) observe("reach", "first-column")
      observeOutcome(observe, "range", () => regionToRange(rangeToRegion(range)))
    },
    check: (_range, observations, expected) =>
      differs("range", "round trip", observations.find((entry) => entry.checkpoint === "range")?.value, expected) ?? pass
  },
  [
    {
      name: "行が1つずれた答え",
      law: "round trip",
      history: { constructed: "複数行" },
      corrupt: (trace, range) =>
        trace.map((entry) => (entry.checkpoint === "range" ? { ...entry, value: { ...range, startLine: range.startLine + 1 } } : entry))
    },
    {
      name: "行の末尾までを列の範囲にした答え",
      law: "round trip",
      history: { constructed: "行全体" },
      corrupt: (trace, range) =>
        trace.map((entry) => (entry.checkpoint === "range" ? { ...entry, value: { ...range, endCharacter: 0 } } : entry))
    }
  ]
)

interface FitPlan {
  readonly range: EditorRange
  readonly lineLengths: ReadonlyArray<number>
}

const fitModel = ({ range, lineLengths }: FitPlan): ReturnType<typeof fitRange> => {
  const inside = range.endLine < lineLengths.length

  if (!inside) {
    return { range: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: undefined }, outOfRange: true }
  }

  const startLength = lineLengths[range.startLine] ?? 0
  const endLength = lineLengths[range.endLine] ?? 0

  return {
    range: {
      ...range,
      startCharacter: range.startCharacter > startLength ? startLength : range.startCharacter,
      endCharacter: range.endCharacter === undefined ? undefined : range.endCharacter > endLength ? endLength : range.endCharacter
    },
    outOfRange: false
  }
}

oracleProperty(
  {
    id: "position/fit",
    law: {
      statement: "文書の外を指す指摘は先頭行に置いて外れたと知らせ、文書の中の指摘は列だけを行の長さに収める",
      authority: "docs/review-run-format.md「読み手の検証規則」の、行数を超える位置の扱い",
      limits: "空の文書(行が0)は扱わない。VS Codeの文書は少なくとも1行あるため"
    },
    owns: ["src/core/position.ts#fitRange"],
    histories: {
      arbitrary: fc.record({ range: rawRange, lineLengths: fc.array(fc.nat(60), { minLength: 1, maxLength: 60 }) }),
      runs: 200,
      fixedSeeds: [3],
      states: ["outside", "clamped", "unchanged"],
      constructed: [
        { name: "文書の外", enters: ["outside"], build: ({ range }) => ({ range: { ...range, lines: 1 }, lineLengths: [5] }) },
        {
          name: "列が行より長い",
          enters: ["clamped"],
          build: ({ range }) => ({ range: { ...range, startLine: 0, lines: 0, startCharacter: 9, width: 3 }, lineLengths: [3] })
        },
        {
          name: "そのまま収まる",
          enters: ["unchanged"],
          build: () => ({ range: { startLine: 1, lines: 0, startCharacter: 2, width: 2 }, lineLengths: [10, 10] })
        }
      ]
    },
    resolve: ({ range, lineLengths }): FitPlan => ({ range: toRange(range), lineLengths }),
    model: fitModel,
    driver: (history, observe) => {
      const expected = fitModel(history)
      observe(
        "reach",
        expected.outOfRange ? "outside" : JSON.stringify(expected.range) === JSON.stringify(history.range) ? "unchanged" : "clamped"
      )
      observeOutcome(observe, "fitted", () => fitRange(history.range, history.lineLengths))
    },
    check: (_history, observations, expected) =>
      differs("fitted", "fit", observations.find((entry) => entry.checkpoint === "fitted")?.value, expected) ?? pass
  },
  [
    {
      name: "外れたことを知らせない答え",
      law: "fit",
      history: { constructed: "文書の外" },
      corrupt: (trace, plan) =>
        trace.map((entry) => (entry.checkpoint === "fitted" ? { ...entry, value: { ...fitModel(plan), outOfRange: false } } : entry))
    }
  ]
)

describe("rangeToRegion", () => {
  it("1行の中の範囲は終わりの行を省き、行の先頭から始まる範囲でも終わりの列があれば始まりの列を書く", () => {
    expect(rangeToRegion({ startLine: 2, startCharacter: 0, endLine: 2, endCharacter: 4 })).toStrictEqual({
      startLine: 3,
      startColumn: 1,
      endColumn: 5
    })
    expect(rangeToRegion({ startLine: 2, startCharacter: 0, endLine: 2, endCharacter: undefined })).toStrictEqual({ startLine: 3 })
  })
})

describe("regionToRange", () => {
  it("列が無ければ行全体にする", () => {
    expect(regionToRange({ startLine: 3 })).toStrictEqual({ startLine: 2, startCharacter: 0, endLine: 2, endCharacter: undefined })
  })

  it("endColumnは範囲の外の列なので、1を引くだけでエディタの終端になる", () => {
    expect(regionToRange({ startLine: 1, startColumn: 5, endColumn: 9 })).toStrictEqual({
      startLine: 0,
      startCharacter: 4,
      endLine: 0,
      endCharacter: 8
    })
  })
})
