import { describe, expect, it } from "vitest"
import { findSwallowedCatches } from "./rule.ts"

describe("findSwallowedCatches", () => {
  it("受けたエラーを使わないcatchと、エラーを受けないcatchを位置付きで見つける", () => {
    const source = [
      "export const f = (run: () => number): number => {",
      "  try {",
      "    return run()",
      "  } catch (error) {",
      "    return 0",
      "  }",
      "}",
      "export const g = (run: () => number): number => {",
      "  try {",
      "    return run()",
      "  } catch {",
      "    return 0",
      "  }",
      "}",
      ""
    ].join("\n")
    expect(findSwallowedCatches("a.ts", source)).toStrictEqual([
      { line: 4, column: 5, message: "catch does not use the caught error" },
      { line: 11, column: 5, message: "catch does not use the caught error" }
    ])
  })

  it("受けたエラーを調べたり投げ直したりするcatchは違反にしない", () => {
    const source = [
      "export const f = (run: () => number, isMissing: (error: unknown) => boolean): number => {",
      "  try {",
      "    return run()",
      "  } catch (error) {",
      "    if (isMissing(error)) {",
      "      return 0",
      "    }",
      "    throw error",
      "  }",
      "}",
      ""
    ].join("\n")
    expect(findSwallowedCatches("a.ts", source)).toStrictEqual([])
  })

  it("同じ名前を、別のcatchの外で使っていても違反にする", () => {
    const source = [
      "const error = 1",
      "export const f = (run: () => number): number => {",
      "  try {",
      "    return run()",
      "  } catch (error) {",
      "    return 0",
      "  }",
      "}",
      "export const g = (): number => error",
      ""
    ].join("\n")
    expect(findSwallowedCatches("a.ts", source)).toHaveLength(1)
  })

  it("構文の誤りは、検査できないことを違反として返す", () => {
    const [finding] = findSwallowedCatches("a.ts", "const = 1\n")
    expect(finding?.message).toMatch(/^cannot parse: /u)
  })
})
