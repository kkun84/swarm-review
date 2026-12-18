import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { criterionFileText } from "../core/front-matter.ts"
import { parseCriterionFile } from "./read-criteria.ts"

describe("criterionFileText", () => {
  it.each([
    {
      shortDescription: "命名規則",
      fullDescription: "名前が役割を表すかを見る。",
      helpUri: "https://example.com/rules/naming",
      body: "# 命名規則\n"
    },
    {
      shortDescription: "記号: # や \"引用符\" や 'quote' を含む題",
      fullDescription: "1行目\n2行目\n---\n{0}も文字のまま",
      body: "---\n本文の区切り\n"
    },
    { shortDescription: "本文の無い観点", fullDescription: "説明", body: "" }
  ])("観点ファイルとして読み直すと、同じ題、説明、helpUri、本文になる($shortDescription)", (criterion) => {
    expect(parseCriterionFile(criterionFileText(criterion), "naming.md")).toStrictEqual(Result.succeed(criterion))
  })

  it("先頭にフロントマターを置き、helpUriが無ければ書かない", () => {
    expect(criterionFileText({ shortDescription: "命名規則", fullDescription: "名前を見る。", body: "# 命名規則\n" })).toBe(
      '---\nshortDescription: "命名規則"\nfullDescription: "名前を見る。"\n---\n# 命名規則\n'
    )
  })
})
