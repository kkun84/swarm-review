import { describe, expect, it } from "vitest"
import { findUnboundCatches } from "./rule.ts"

describe("findUnboundCatches", () => {
  it("エラーを受けないcatchを位置付きで見つける", () => {
    const source = [
      "export const f = (run: () => number): number => {",
      "  try {",
      "    return run()",
      "  } catch {",
      "    return 0",
      "  }",
      "}",
      ""
    ].join("\n")

    expect(findUnboundCatches("a.ts", source)).toStrictEqual([{ line: 4, column: 5, message: "catch does not bind the caught error" }])
  })

  it("エラーを名前や分割代入で受けるcatchは違反にしない", () => {
    const source = [
      "export const f = (run: () => number): number => {",
      "  try {",
      "    return run()",
      "  } catch (error) {",
      "    throw error",
      "  }",
      "}",
      "export const g = (run: () => number): string => {",
      "  try {",
      "    return String(run())",
      "  } catch ({ message }) {",
      "    return String(message)",
      "  }",
      "}",
      ""
    ].join("\n")

    expect(findUnboundCatches("a.ts", source)).toStrictEqual([])
  })

  it("構文解析に失敗したファイルを違反にする", () => {
    expect(findUnboundCatches("a.ts", "try {")).toHaveLength(1)
  })
})
