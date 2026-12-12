import { describe, expect, it } from "vitest"
import { findThrows } from "./rule.ts"

describe("findThrows", () => {
  it("throwとtryを位置付きで見つける", () => {
    const source = [
      "export const f = (): number => {",
      "  try {",
      '    throw new Error("x")',
      "  } catch {",
      "    return 0",
      "  }",
      "}",
      ""
    ].join("\n")

    expect(findThrows("a.ts", source)).toStrictEqual([
      { line: 2, column: 3, message: "try is not allowed" },
      { line: 3, column: 5, message: "throw is not allowed" }
    ])
  })

  it("Result.tryと、文字列の中のthrowは違反にしない", () => {
    const source = [
      'import { Result } from "effect"',
      "export const f = (text: string) => Result.try(() => JSON.parse(text) as unknown)",
      'export const g = "throw"',
      ""
    ].join("\n")

    expect(findThrows("a.ts", source)).toStrictEqual([])
  })

  it("構文の誤りは、検査できないことを違反として返す", () => {
    const [finding] = findThrows("a.ts", "const = 1\n")
    expect(finding?.message).toMatch(/^cannot parse: /)
  })
})
