import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { canDecode, decodeText, isBinary, isKnownEncoding, isUtf8, textEncoding } from "./text.ts"

describe("text", () => {
  const sjis = new Uint8Array([0x82, 0xa0, 0x0a])

  it("UTF-8として読めるかを判定する", () => {
    expect(isUtf8(new TextEncoder().encode("あ"))).toBe(true)
    expect(isUtf8(sjis)).toBe(false)
  })

  it("指定の文字コードで読む", () => {
    expect(decodeText(sjis, "shift_jis")).toBe("あ\n")
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), "utf-8")).toBe("a")
  })

  it("NULを含むものをバイナリとみなす", () => {
    expect([isBinary(new Uint8Array([1, 0])), isBinary(sjis)]).toStrictEqual([true, false])
  })

  it("文字コードの名前を確かめる", () => {
    expect([isKnownEncoding("shift_jis"), isKnownEncoding("euc-jp"), isKnownEncoding("nope")]).toStrictEqual([true, true, false])
  })

  it("指定の文字コードで誤り無く読めるかを確かめる", () => {
    expect([canDecode(sjis, "shift_jis"), canDecode(new Uint8Array([0xff, 0xff]), "shift_jis")]).toStrictEqual([true, false])
  })

  it("スナップショットの文字コードを、UTF-8、指定の文字コードの順に決める", () => {
    expect([
      textEncoding(new TextEncoder().encode("あ"), "shift_jis"),
      textEncoding(sjis, "shift_jis"),
      textEncoding(sjis),
      textEncoding(new Uint8Array([0xff, 0xff]), "shift_jis"),
      textEncoding(new Uint8Array([0x61, 0]), "shift_jis")
    ]).toStrictEqual([
      Result.succeed("utf-8"),
      Result.succeed("shift_jis"),
      Result.fail("undecodable"),
      Result.fail("undecodable"),
      Result.fail("binary")
    ])
  })
})
