import { describe, expect, it } from "vitest"
import { parseDiffSpec } from "./diff-spec.ts"

const REPOSITORY = "https://github.com/example/app.git"
const BEFORE = { repositoryUri: REPOSITORY, revisionId: "a1b2c3d", branch: "main", label: "main (a1b2c3d)" }
const WORKING_TREE = { workingTree: "." }

const spec = (changes: ReadonlyArray<unknown>, before: unknown = BEFORE, after: unknown = WORKING_TREE): string =>
  JSON.stringify({ before, after, changes })

const parse = (text: string) => parseDiffSpec(text, "/tmp/w")

describe("parseDiffSpec", () => {
  it("状態と変更を読み、パスの書き方の揺れを揃える", () => {
    expect(
      parse(
        spec(
          [
            { status: "modified", before: "src\\a.c", after: "./src/a.c" },
            { status: "renamed", before: "old.c", after: "lib/new.c" },
            { status: "added", after: "n.c" },
            { status: "deleted", before: "d.c", after: null }
          ],
          { repositoryUri: REPOSITORY, revisionId: "a1b2c3d" },
          { workingTree: "./app//", label: "" }
        )
      )
    ).toStrictEqual({
      ok: true,
      spec: {
        before: { revision: { repositoryUri: REPOSITORY, revisionId: "a1b2c3d" } },
        after: { workingTree: "app" },
        folders: { before: "/tmp/w/before", after: "app" },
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
      parse(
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
      parse(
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

describe("parseDiffSpec の変更前と変更後", () => {
  it("変更前はリビジョンとして読み、取り出す先は作業フォルダのbeforeにする", () => {
    expect(parse(spec([]))).toStrictEqual({
      ok: true,
      spec: {
        before: { label: "main (a1b2c3d)", revision: { repositoryUri: REPOSITORY, revisionId: "a1b2c3d", branch: "main" } },
        after: { workingTree: "" },
        folders: { before: "/tmp/w/before", after: "" },
        changes: []
      }
    })
  })

  it("変更後のリビジョンは作業フォルダのafterに取り出したものとして読む", () => {
    const after = { repositoryUri: REPOSITORY, revisionId: "e5f6a7b", label: "feature" }

    expect(parse(spec([], BEFORE, after))).toMatchObject({
      ok: true,
      spec: {
        after: { label: "feature", revision: { repositoryUri: REPOSITORY, revisionId: "e5f6a7b" } },
        folders: { before: "/tmp/w/before", after: "/tmp/w/after" }
      }
    })
  })

  it("リビジョンの項目が欠けているか形が違えば、その場所を挙げて拒む", () => {
    expect([
      parse(spec([], { repositoryUri: REPOSITORY })),
      parse(spec([], { revisionId: "a1b2c3d" })),
      parse(spec([], { ...BEFORE, repositoryUri: "git@github.com:example/app.git" })),
      parse(spec([], { ...BEFORE, branch: "" })),
      parse(spec([], { ...BEFORE, label: 1 })),
      parse(spec([], BEFORE, { label: "作業ツリー" })),
      parse(spec([], BEFORE, { workingTree: ".", label: 1 })),
      parse(spec([], "main")),
      parse(spec([], BEFORE, "."))
    ]).toStrictEqual([
      { ok: false, errors: ["before.revisionId: 文字列ではありません"] },
      { ok: false, errors: ["before.repositoryUri: 文字列ではありません"] },
      { ok: false, errors: ["before.repositoryUri: 絶対URIではありません(git@github.com:example/app.git)"] },
      { ok: false, errors: ["before.branch: 空の文字列です"] },
      { ok: false, errors: ["before.label: 文字列ではありません"] },
      { ok: false, errors: ["after.repositoryUri: 文字列ではありません"] },
      { ok: false, errors: ["after.label: 文字列ではありません"] },
      { ok: false, errors: ["before: オブジェクトではありません"] },
      { ok: false, errors: ["after: オブジェクトではありません"] }
    ])
  })

  it("変更後の作業ツリーはワークスペースの中のフォルダに限り、リビジョンと一緒には書けない", () => {
    expect([
      parse(spec([], BEFORE, { workingTree: "../app" })),
      parse(spec([], BEFORE, { workingTree: 1 })),
      parse(spec([], BEFORE, { workingTree: ".", repositoryUri: REPOSITORY, revisionId: "e5f6a7b" }))
    ]).toStrictEqual([
      { ok: false, errors: ["after.workingTree: ワークスペースの中のフォルダを相対パスで書いてください(../app)"] },
      { ok: false, errors: ["after.workingTree: 文字列ではありません"] },
      { ok: false, errors: ["after: workingTreeとrevisionIdは、どちらか一方だけを書きます"] }
    ])
  })

  it("JSONでないか、変更の一覧が無ければ拒む", () => {
    expect([parse("[]"), parse(JSON.stringify({ before: BEFORE, after: WORKING_TREE }))]).toStrictEqual([
      { ok: false, errors: [expect.stringMatching(/^diff\.json: /u)] },
      { ok: false, errors: [expect.stringMatching(/^changes: /u)] }
    ])
  })
})
