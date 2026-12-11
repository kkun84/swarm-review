import { describe, expect, it } from "vitest"
import {
  array,
  boolean,
  index,
  JsonError,
  nonEmptyString,
  object,
  oneOf,
  optional,
  parseJson,
  positiveInteger,
  string
} from "./json-reader.ts"

/** 読んで投げたエラーの文。投げなければ空。 */
const fails = (read: () => unknown): string => {
  try {
    read()
    return ""
  } catch (error) {
    return error instanceof JsonError ? error.message : "other"
  }
}

describe("json-reader", () => {
  it("場所の分かるエラーで値を読む", () => {
    expect(fails(() => parseJson("{", "f"))).toMatch(/^f: JSONとして読めません/u)
    expect(fails(() => object([], "a"))).toBe("a: オブジェクトではありません")
    expect(fails(() => object(null, "a"))).toBe("a: オブジェクトではありません")
    expect(fails(() => array({}, "a"))).toBe("a: 配列ではありません")
    expect(fails(() => string(1, "a"))).toBe("a: 文字列ではありません")
    expect(fails(() => nonEmptyString("", "a"))).toBe("a: 空の文字列です")
    expect(fails(() => boolean("true", "a"))).toBe("a: 真偽値ではありません")
    expect(fails(() => positiveInteger(0, "a"))).toBe("a: 1以上の整数ではありません")
    expect(fails(() => positiveInteger(1.5, "a"))).toBe("a: 1以上の整数ではありません")
    expect(fails(() => index(-1, "a"))).toBe("a: 0以上の整数ではありません")
    expect(fails(() => oneOf("x", ["a", "b"], "k"))).toBe("k: a、bのどれでもありません")
  })

  it("正しい値はそのまま返す", () => {
    expect([index(0, "a"), positiveInteger(3, "a"), boolean(false, "a"), oneOf("b", ["a", "b"], "k")]).toStrictEqual([0, 3, false, "b"])
    expect(optional(undefined, () => 1)).toBeUndefined()
    expect(optional(2, (value) => value)).toBe(2)
  })
})
