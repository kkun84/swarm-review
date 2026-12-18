import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { decodeText, isBinary, NOT_UTF8, splitLines } from "./text.ts"

describe("text", () => {
  it("UTF-8として読み、BOMを除く", () => {
    expect(decodeText(new TextEncoder().encode("あ"))).toStrictEqual(Result.succeed("あ"))
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toStrictEqual(Result.succeed("a"))
  })

  it("UTF-8として正しくないバイト列は、置換文字にせず誤りにする", () => {
    expect(decodeText(new Uint8Array([0x61, 0x82, 0xa0]))).toStrictEqual(Result.fail(NOT_UTF8))
    expect(decodeText(new Uint8Array([0xe3, 0x81]))).toStrictEqual(Result.fail(NOT_UTF8))
  })

  it("NULを含むものをバイナリとみなす", () => {
    expect([isBinary(new Uint8Array([1, 0])), isBinary(new Uint8Array([0x82, 0xa0, 0x0a]))]).toStrictEqual([true, false])
  })

  it("CRLF、CR、LFのどれでも行を分け、末尾の改行の後に空の行を残す", () => {
    expect(splitLines("a\r\nb\rc\nd\n")).toStrictEqual(["a", "b", "c", "d", ""])
  })
})
