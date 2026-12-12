import { describe, expect, it } from "vitest"
import { decodeText, isBinary } from "./text.ts"

describe("text", () => {
  it("UTF-8として読み、BOMを除く", () => {
    expect(decodeText(new TextEncoder().encode("あ"))).toBe("あ")
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe("a")
  })

  it("NULを含むものをバイナリとみなす", () => {
    expect([isBinary(new Uint8Array([1, 0])), isBinary(new Uint8Array([0x82, 0xa0, 0x0a]))]).toStrictEqual([true, false])
  })
})
