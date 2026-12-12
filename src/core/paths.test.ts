import { describe, expect, it } from "vitest"
import { baseName, isDirectChild, isSafeRelativePath, isWorkspacePath, joinPath, normalizePath, relativePath } from "./paths.ts"

describe("paths", () => {
  it.each(["a", "a/b.c", "日本語/ファイル 1.txt", "a..b/c", "a/b:c"])("%sは安全", (path) => {
    expect(isSafeRelativePath(path)).toBe(true)
  })

  it.each(["", "/a", "a//b", "a/./b", "a/../b", "..", "a\\b", "C:/a", "file:a", "a/"])("%sは安全でない", (path) => {
    expect(isSafeRelativePath(path)).toBe(false)
  })

  it("区切りをそろえ、.の区間を落とす", () => {
    expect(normalizePath(".\\src\\app\\")).toBe("src/app")
    expect(normalizePath("././a/")).toBe("a")
    expect(normalizePath("a/./b//c")).toBe("a/b/c")
    expect(normalizePath(".")).toBe("")
    expect(normalizePath("./")).toBe("")
  })

  it("..と絶対パスは、正規化しても残す", () => {
    expect(normalizePath("../x/a.c")).toBe("../x/a.c")
    expect(normalizePath("/abs/a.c")).toBe("/abs/a.c")
    expect(normalizePath("C:\\abs")).toBe("C:/abs")
  })

  it.each([
    [".\\src\\app\\", "src/app"],
    ["a/./b//c/..", "a/b"],
    [".", ""],
    ["../../x/a.c", "../../x/a.c"],
    ["src/../../x", "../x"],
    ["a/b:c", "a/b:c"]
  ])("相対パスの%sを%sに揃える", (path, expected) => {
    expect(relativePath(path)).toBe(expected)
  })

  it.each(["/abs/a.c", "\\abs", "C:/abs", "c:\\abs", "http://example.com/a"])("%sは相対パスでない", (path) => {
    expect(relativePath(path)).toBeUndefined()
  })

  it("ワークスペースのパスは、ルートか安全な相対パス", () => {
    expect([isWorkspacePath(""), isWorkspacePath("src"), isWorkspacePath("../x"), isWorkspacePath("/a")]).toStrictEqual([
      true,
      true,
      false,
      false
    ])
  })

  it("直下の1区間だけを子とみなす", () => {
    expect(isDirectChild(".review-history/run", ".review-history")).toBe(true)
    expect(isDirectChild(".review-history/run/x", ".review-history")).toBe(false)
    expect(isDirectChild(".review-history/..", ".review-history")).toBe(false)
    expect(isDirectChild(".review-history", ".review-history")).toBe(false)
    expect(isDirectChild(".review-historyx/run", ".review-history")).toBe(false)
  })

  it("パスをつなぎ、最後の区間を取り出す", () => {
    expect(joinPath("a/", "", "/b", "c")).toBe("a/b/c")
    expect(baseName("a/b/c.ts")).toBe("c.ts")
    expect(baseName("c.ts")).toBe("c.ts")
  })
})
