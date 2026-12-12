import { describe, expect, it } from "vitest"
import { parseDiffSpec } from "./diff-spec.ts"

const V1 = { path: "v1" }
const V2 = { path: "v2" }

const spec = (changes: ReadonlyArray<unknown>, before: unknown = V1, after: unknown = V2): string =>
  JSON.stringify({ before, after, changes })

describe("parseDiffSpec", () => {
  it("状態と変更を読み、パスの書き方の揺れを揃える", () => {
    expect(
      parseDiffSpec(
        spec(
          [
            { status: "modified", before: "src\\a.c", after: "./src/a.c" },
            { status: "renamed", before: "old.c", after: "lib/new.c" },
            { status: "added", after: "n.c" },
            { status: "deleted", before: "d.c", after: null }
          ],
          { path: "./base/", label: "main" },
          { path: ".", label: "" }
        )
      )
    ).toStrictEqual({
      ok: true,
      spec: {
        before: { path: "base", label: "main" },
        after: { path: "" },
        changes: [
          { status: "modified", before: "src/a.c", after: "src/a.c" },
          { status: "renamed", before: "old.c", after: "lib/new.c" },
          { status: "added", before: null, after: "n.c" },
          { status: "deleted", before: "d.c", after: null }
        ]
      }
    })
  })

  it("変更ごとの誤りを全部集めて返す", () => {
    expect(
      parseDiffSpec(
        spec([
          { status: "added", before: "a.c", after: "a.c" },
          { status: "deleted", after: "b.c" },
          { status: "copied", before: "c.c" },
          { status: "modified", before: "/x.c", after: "x.c" },
          { status: "moved", before: "y.c", after: "y.c" },
          { status: "deleted", before: "e.c", after: "e.c" },
          { status: "added", after: "./" }
        ])
      )
    ).toStrictEqual({
      ok: false,
      errors: [
        "changes[0]: addedにはafterだけを書きます",
        "changes[1]: deletedにはbeforeだけを書きます",
        "changes[2]: copiedにはbeforeとafterの両方を書きます",
        "changes[3].before: 状態のフォルダの中のファイルを相対パスで書いてください(/x.c)",
        expect.stringMatching(/^changes\[4\]\.status: /u),
        "changes[5]: deletedにはbeforeだけを書きます",
        "changes[6].after: 状態のフォルダの中のファイルを相対パスで書いてください(./)"
      ]
    })
  })

  it("変更後の同じファイルを2つの変更が持てば拒み、変更前の同じファイルは許す", () => {
    expect(
      parseDiffSpec(
        spec([
          { status: "modified", before: "a.c", after: "a.c" },
          { status: "copied", before: "a.c", after: "b.c" },
          { status: "added", after: "a.c" },
          { status: "deleted", before: "z.c" },
          { status: "deleted", before: "y.c" }
        ])
      )
    ).toStrictEqual({ ok: false, errors: ["changes[2].after: 変更後の同じファイルが、2つ以上の変更にあります(a.c)"] })
  })
})

describe("parseDiffSpec の状態の誤り", () => {
  it("変更前と変更後に同じフォルダを書けば拒む", () => {
    expect(parseDiffSpec(spec([], { path: "v1" }, { path: "./v1/" }))).toStrictEqual({
      ok: false,
      errors: ["after.path: 変更前と変更後に同じフォルダが書かれています"]
    })
  })

  it("状態と変更の一覧の形が違えば、その場所を挙げて拒む", () => {
    expect([
      parseDiffSpec("[]"),
      parseDiffSpec(JSON.stringify({ before: { path: "v1", label: 1 }, after: { path: "v2" }, changes: [] })),
      parseDiffSpec(JSON.stringify({ before: { path: "v1" }, after: { path: 2 }, changes: [] })),
      parseDiffSpec(JSON.stringify({ before: { path: "../v1" }, after: { path: "v2" }, changes: [] })),
      parseDiffSpec(JSON.stringify({ before: { path: "v1" }, after: { path: "v2" } }))
    ]).toStrictEqual([
      { ok: false, errors: [expect.stringMatching(/^\.work\/diff\.json: /u)] },
      { ok: false, errors: [expect.stringMatching(/^before\.label: /u)] },
      { ok: false, errors: [expect.stringMatching(/^after\.path: /u)] },
      { ok: false, errors: ["before.path: ワークスペースの中のフォルダを相対パスで書いてください(../v1)"] },
      { ok: false, errors: [expect.stringMatching(/^changes: /u)] }
    ])
  })

  it("状態のリビジョンを読み、repositoryUriが絶対URIでなければ拒む", () => {
    const versionControl = { repositoryUri: "https://github.com/example/app.git", revisionId: "abc", branch: "main" }
    expect([
      parseDiffSpec(spec([], { path: "v1", versionControl }, { path: "v2", versionControl })),
      parseDiffSpec(spec([], V1, { path: "v2", versionControl: { repositoryUri: "example/app" } })),
      parseDiffSpec(spec([], V1, { path: "v2", versionControl: "main" })),
      parseDiffSpec(spec([], { path: "v1", versionControl: "main" }, V2)),
      parseDiffSpec(spec([], V1, { path: "v2", versionControl: { revisionId: "abc" } })),
      parseDiffSpec(spec([], V1, "v2")),
      parseDiffSpec(spec([], "v1"))
    ]).toStrictEqual([
      { ok: true, spec: { before: V1, after: V2, beforeRevision: versionControl, afterRevision: versionControl, changes: [] } },
      { ok: false, errors: ["after.versionControl.repositoryUri: 絶対URIではありません(example/app)"] },
      { ok: false, errors: ["after.versionControl: オブジェクトではありません"] },
      { ok: false, errors: ["before.versionControl: オブジェクトではありません"] },
      { ok: false, errors: ["after.versionControl.repositoryUri: 文字列ではありません"] },
      { ok: false, errors: ["after: オブジェクトではありません"] },
      { ok: false, errors: ["before: オブジェクトではありません"] }
    ])
  })
})
