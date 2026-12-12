import { describe, expect, it } from "vitest"
import { runId, runIdTime, uuidFromBytes } from "./run-id.ts"

describe("runId", () => {
  it("UTCの時刻と4桁の乱数を並べる", () => {
    expect(runId(new Date(Date.UTC(2026, 11, 1, 8, 3, 9, 500)), 0x3fa)).toBe("20261201T080309Z-03fa")
  })

  it("実行IDから開始時刻を秒まで戻す", () => {
    const time = new Date(Date.UTC(2026, 0, 2, 3, 4, 5))
    expect(runIdTime(runId(time, 65535))?.toISOString()).toBe(time.toISOString())
    expect(runIdTime("not-a-run")).toBeUndefined()
    expect(runIdTime("20261399T000000Z-0000")).toBeUndefined()
    expect(runIdTime("20260230T000000Z-0000")).toBeUndefined()
  })

  it("名前の順が時刻の順になる", () => {
    const earlier = runId(new Date(Date.UTC(2026, 8, 30, 23, 59, 59)), 65535)
    const later = runId(new Date(Date.UTC(2026, 9, 1, 0, 0, 0)), 0)
    expect(earlier.localeCompare(later)).toBeLessThan(0)
  })

  it("UUID v4のバージョンと変種のビットを立てる", () => {
    expect(uuidFromBytes(Array.from({ length: 16 }, () => 0xff))).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff")
    expect(uuidFromBytes(Array.from({ length: 16 }, () => 0))).toBe("00000000-0000-4000-8000-000000000000")
  })
})
