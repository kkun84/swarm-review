import { describe, expect, it } from "vitest"
import { conflictingCriteria, criterionId, criterionName, findingsFileName, isCriteriaFile } from "./criteria.ts"

describe("criteria", () => {
  it("相対パスから拡張子を除いてIDにする", () => {
    expect(criterionId("security/input.md")).toBe("security/input")
    expect(criterionId("NAMING.MD")).toBe("NAMING")
    expect(criterionId("v1.md-rules/naming.md")).toBe("v1.md-rules/naming")
  })

  it("frontmatterの後の最初の見出しを表示名にする", () => {
    expect(criterionName("---\ntitle: x\n# not heading\n---\n本文\n## 入力検証 ##\n# 次", "id")).toBe("入力検証")
    expect(criterionName("---\ntitle: x\n---\n# 命名規則\n", "id")).toBe("命名規則")
  })

  it("コードブロックの中の#は見出しにしない", () => {
    expect(criterionName("```sh\n# comment\n```\n# 本当の見出し\n", "id")).toBe("本当の見出し")
    expect(criterionName("~~~\n# x\n~~~\n", "id")).toBe("id")
    expect(criterionName("````md\n```\n# x\n````\n# 外\n", "id")).toBe("外")
    expect(criterionName("   ```\n# x\n   ```\n# 外\n", "id")).toBe("外")
    expect(criterionName("```\n~~~\n# x\n``` sh\n# y\n```\n# 外\n", "id")).toBe("外")
    expect(criterionName("本文の ``` は囲みではない\n# 見出し\n", "id")).toBe("見出し")
  })

  it("コードブロックは、開きと同じ文字で同じ長さ以上の、情報の無い行だけで閉じる", () => {
    expect(criterionName("~~~~\n~~~\n# x\n~~~~\n# 外\n", "id")).toBe("外")
    expect(criterionName("~~~~\n# x\n~~~~~\n# 外\n", "id")).toBe("外")
    expect(criterionName("```\n本文 ```\n# x\n```\n# 外\n", "id")).toBe("外")
    expect(criterionName("```\n```sh\n# x\n```\n# 外\n", "id")).toBe("外")
  })

  it("見出しの末尾の#は、前に空白がある時だけ閉じの記号とみなす", () => {
    expect(criterionName("# C#\n", "id")).toBe("C#")
    expect(criterionName("# 入力検証 ##\n", "id")).toBe("入力検証")
    expect(criterionName("#  入力検証  ##  \n", "id")).toBe("入力検証")
  })

  it("先頭でない---の間は、frontmatterとみなさない", () => {
    expect(criterionName("本文\n\n---\n# 区切りの後\n---\n", "id")).toBe("区切りの後")
  })

  it("見出しが無ければIDを使う", () => {
    expect(criterionName("見出しなし\n#タグ\n本文の # は見出しではない\n#   \n", "naming")).toBe("naming")
  })

  it("IDの/を指摘ファイルの名前に使わない", () => {
    expect(findingsFileName("security/input")).toBe("security__input.jsonl")
  })

  it("指摘ファイルの名前が重なる観点を挙げる", () => {
    expect(conflictingCriteria(["a/b", "a__b", "c", "A", "a"])).toStrictEqual(["a/b", "a__b", "A", "a"])
    expect(conflictingCriteria(["a", "b"])).toStrictEqual([])
  })

  it("Markdownだけを観点ファイルにする", () => {
    expect([isCriteriaFile("a.md"), isCriteriaFile("a.MD"), isCriteriaFile("a.md.txt")]).toStrictEqual([true, true, false])
  })
})
