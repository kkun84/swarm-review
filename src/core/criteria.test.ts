import { describe, expect, it } from "vitest"
import { criterionId, criterionName, findingsFileName, isCriteriaFile } from "./criteria.ts"

describe("criteria", () => {
  it("相対パスから拡張子を除いてIDにする", () => {
    expect(criterionId("security/input.md")).toBe("security/input")
    expect(criterionId("NAMING.MD")).toBe("NAMING")
  })

  it("frontmatterの後の最初の見出しを表示名にする", () => {
    expect(criterionName("---\ntitle: x\n# not heading\n---\n本文\n## 入力検証 ##\n# 次", "id")).toBe("入力検証")
  })

  it("見出しが無ければIDを使う", () => {
    expect(criterionName("見出しなし\n#タグ", "naming")).toBe("naming")
  })

  it("IDの/を指摘ファイルの名前に使わない", () => {
    expect(findingsFileName("security/input")).toBe("security__input.json")
  })

  it("Markdownだけを観点ファイルにする", () => {
    expect([isCriteriaFile("a.md"), isCriteriaFile("a.MD"), isCriteriaFile("a.md.txt")]).toStrictEqual([true, true, false])
  })
})
