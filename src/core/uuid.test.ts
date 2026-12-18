import { describe, expect, it } from "vitest"
import { isGuid, isUuidV4, uuidFromBytes, uuidsFromBytes } from "./uuid.ts"

describe("uuidFromBytes", () => {
  it("乱数のバイトを16進数の2桁ずつに並べ、UUIDのバージョンと変種(variant)の位を立てる", () => {
    expect(uuidFromBytes(Array.from({ length: 16 }, (_, at) => at))).toBe("00010203-0405-4607-8809-0a0b0c0d0e0f")
    expect(uuidFromBytes(Array.from({ length: 16 }, () => 0xff))).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff")
  })

  it("16バイトずつ区切って、求めた数のUUIDを作る", () => {
    const bytes = [...Array.from({ length: 16 }, () => 0x11), ...Array.from({ length: 16 }, () => 0x22)]

    expect(uuidsFromBytes(bytes, 2)).toStrictEqual(["11111111-1111-4111-9111-111111111111", "22222222-2222-4222-a222-222222222222"])
  })
})

describe("isGuid と isUuidV4", () => {
  it.each([
    ["00010203-0405-4607-8809-0a0b0c0d0e0f", true, true],
    ["00010203-0405-1607-8809-0a0b0c0d0e0f", true, false],
    ["00010203-0405-4607-c809-0a0b0c0d0e0f", true, false],
    ["00010203-0405-4607-8809-0A0B0C0D0E0F", false, false],
    ["{00010203-0405-4607-8809-0a0b0c0d0e0f}", false, false],
    ["00010203040546078809 0a0b0c0d0e0f", false, false],
    ["", false, false]
  ])("%sは、GUIDとして%s、UUID v4として%s", (text, guid, v4) => {
    expect([isGuid(text), isUuidV4(text)]).toStrictEqual([guid, v4])
  })
})
