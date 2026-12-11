import { describe, expect, it } from "vitest"
import { baseName, isSafeRelativePath, joinPath, normalizePath } from "./paths.ts"

describe("paths", () => {
  it.each(["a", "a/b.c", "日本語/ファイル 1.txt", "a..b/c"])("%sは安全", (path) => {
    expect(isSafeRelativePath(path)).toBe(true)
  })

  it.each(["", "/a", "a//b", "a/./b", "a/../b", "..", "a\\b", "C:/a", "file:a", "a/"])("%sは安全でない", (path) => {
    expect(isSafeRelativePath(path)).toBe(false)
  })

  it("区切りをそろえる", () => {
    expect(normalizePath(".\\src\\app\\")).toBe("src/app")
    expect(normalizePath("././a/")).toBe("a")
    expect(joinPath("a/", "", "/b", "c")).toBe("a/b/c")
    expect(baseName("a/b/c.ts")).toBe("c.ts")
    expect(baseName("c.ts")).toBe("c.ts")
  })
})
