import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { criterionFileOf, readFrontMatter, splitFrontMatter } from "./front-matter.ts"

describe("criterionFileOf", () => {
  const document = { ruleId: "naming", body: "本文" }

  it("観点にhelpUriがあれば書き、無ければ書かない", () => {
    expect([
      criterionFileOf({ rule: { id: "naming", helpUri: "https://example.com/naming" }, document }),
      criterionFileOf({ rule: { id: "naming" }, document })
    ]).toStrictEqual([
      { shortDescription: "naming", fullDescription: "naming", helpUri: "https://example.com/naming", body: "本文" },
      { shortDescription: "naming", fullDescription: "naming", body: "本文" }
    ])
  })
})

describe("front-matter", () => {
  it("先頭の---から次の---までをフロントマターとして本文と分ける", () => {
    expect(splitFrontMatter("---\na: 1\n# x\n---\n# 題\n")).toStrictEqual({ frontMatter: "a: 1\n# x", body: "# 題\n" })
    expect(splitFrontMatter("---\r\na: 1\r\n---\r\n本文")).toStrictEqual({ frontMatter: "a: 1", body: "本文" })
    expect(splitFrontMatter("---\n---\n本文")).toStrictEqual({ frontMatter: "", body: "本文" })
    expect(splitFrontMatter("---\na: 1\n---")).toStrictEqual({ frontMatter: "a: 1", body: "" })
  })

  it("先頭でない---や、閉じの無い---は、フロントマターとみなさない", () => {
    expect(splitFrontMatter("本文\n\n---\n# 区切りの後\n---\n")).toStrictEqual({
      frontMatter: undefined,
      body: "本文\n\n---\n# 区切りの後\n---\n"
    })
    expect(splitFrontMatter("---\na: 1\n")).toStrictEqual({ frontMatter: undefined, body: "---\na: 1\n" })
    expect(splitFrontMatter("---\na: 1\n---x\n")).toStrictEqual({ frontMatter: undefined, body: "---\na: 1\n---x\n" })
  })

  it("フロントマターからshortDescriptionとfullDescriptionと、書かれている時だけhelpUriを読む", () => {
    expect(readFrontMatter({ shortDescription: "命名", fullDescription: "名前を見る。" }, "a.md")).toStrictEqual(
      Result.succeed({ shortDescription: "命名", fullDescription: "名前を見る。" })
    )
    expect(
      readFrontMatter({ shortDescription: "命名", fullDescription: "名前を見る。", helpUri: "https://example.com/naming" }, "a.md")
    ).toStrictEqual(Result.succeed({ shortDescription: "命名", fullDescription: "名前を見る。", helpUri: "https://example.com/naming" }))
  })

  it("説明は1024文字まで受け付け、文字はUTF-16の符号単位で数える", () => {
    const long = "😀".repeat(512)
    expect(readFrontMatter({ shortDescription: long, fullDescription: long }, "a.md")).toStrictEqual(
      Result.succeed({ shortDescription: long, fullDescription: long })
    )
    expect(readFrontMatter({ shortDescription: "あ".repeat(1025), fullDescription: `${long}a` }, "a.md")).toStrictEqual(
      Result.fail(["a.md: shortDescription: 1024文字を超えています", "a.md: fullDescription: 1024文字を超えています"])
    )
  })

  it.each([
    ["マッピングでない", ["x"], ["a.md: フロントマターがYAMLのマッピングではありません"]],
    ["空", null, ["a.md: フロントマターがYAMLのマッピングではありません"]],
    ["説明が無い", {}, ["a.md: shortDescription: 文字列ではありません", "a.md: fullDescription: 文字列ではありません"]],
    [
      "説明が空",
      { shortDescription: "", fullDescription: "" },
      ["a.md: shortDescription: 空の文字列です", "a.md: fullDescription: 空の文字列です"]
    ],
    [
      "helpUriが相対",
      { shortDescription: "x", fullDescription: "x", helpUri: "rules/naming" },
      ["a.md: helpUri: httpかhttpsのURIではありません(rules/naming)"]
    ],
    ["helpUriが文字列でない", { shortDescription: "x", fullDescription: "x", helpUri: 1 }, ["a.md: helpUri: 文字列ではありません"]],
    [
      "知らない項目がある",
      { shortDescription: "x", fullDescription: "x", name: "x" },
      ["a.md: name: 書ける項目はshortDescription、fullDescription、helpUriだけです"]
    ]
  ])("フロントマターに問題がある場合(%s)は、誤りを全て挙げる", (_, value, errors) => {
    expect(readFrontMatter(value, "a.md")).toStrictEqual(Result.fail(errors))
  })
})
