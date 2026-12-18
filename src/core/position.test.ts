import { differs, pass } from "@tanstack/oracles"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { rangeToRegion, regionToRange, type EditorRange } from "./position.ts"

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
