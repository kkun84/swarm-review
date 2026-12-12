import { describe, expect, it } from "vitest"
import { decodeText, isBinary, sameBytes } from "./text.ts"

describe("text", () => {
  const bytes = new Uint8Array([0x82, 0xa0, 0x0a])

  it("UTF-8として読み、BOMを除く", () => {
    expect(decodeText(new TextEncoder().encode("あ"))).toBe("あ")
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe("a")
  })

  it("NULを含むものをバイナリとみなす", () => {
    expect([isBinary(new Uint8Array([1, 0])), isBinary(bytes)]).toStrictEqual([true, false])
  })

  it("バイト列を比べる", () => {
    expect([
      sameBytes(bytes, new Uint8Array([0x82, 0xa0, 0x0a])),
      sameBytes(bytes, new Uint8Array([0x82])),
      sameBytes(bytes, new Uint8Array([0x82, 0xa0, 0x0a, 0x00])),
      sameBytes(bytes, new Uint8Array([0, 0, 0]))
    ]).toStrictEqual([true, false, false, false])
  })
})
