import { assert, describe, expect, it } from "vitest"
import { Option, Result } from "effect"
import {
  commentsFor,
  commentTargets,
  readCreatedReview,
  readDiff,
  readFailure,
  readFile,
  readPage,
  readPatchedRows,
  type PatchedRow,
  type ReviewBoardFile
} from "./review-board.ts"
import { checkedRun, findingGuid, RUN_GUID } from "../layers/test/runs.ts"
import type { Finding, ReviewRun } from "./review-run.ts"

const AFTER = "int a;\nint <b> = \"x\" & 'y';\nint c;\nint d;\n"

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  guid: findingGuid(0),
  replies: [],
  ruleId: "naming",
  level: "warning",
  message: "名前が短い",
  artifactIndex: 1,
  region: { startLine: 3 },
  ...overrides
})

const record = {
  guid: RUN_GUID,
  tool: { name: "reviewdesk", version: "0.1.0" },
  startTime: "2026-12-13T07:35:03.000Z",
  endTime: "2026-12-13T07:40:00.000Z",
  successful: true,
  rules: [{ id: "naming", shortDescription: "命名規則", fullDescription: "名前が役割を表すかを見る。" }],
  criteria: { folder: "review-criteria", documents: [{ ruleId: "naming", body: "# 命名規則\n" }], unfinished: [] },
  artifacts: [
    { side: "before", path: "src/a.c", contents: "int a;\nint c;\nint x;\nint d;\n" },
    { side: "after", path: "src/a.c", contents: AFTER },
    { side: "after", path: "src/b.c", contents: "b\n" }
  ]
} as const

const diffRun = (findings: ReadonlyArray<Finding>): ReviewRun =>
  checkedRun({
    ...record,
    findings,
    kind: "diff",
    diff: {
      before: { revision: { repositoryUri: "svn://example/repo", revisionId: "10" } },
      after: { workingTree: "" },
      changes: [
        { status: "modified", before: "src/a.c", after: "src/a.c" },
        { status: "added", before: null, after: "src/b.c" }
      ],
      pairs: [
        { status: "modified", before: 0, after: 1 },
        { status: "added", before: null, after: 2 }
      ]
    }
  })

const A_FILE: ReviewBoardFile = { id: 7, destFile: "trunk/src/a.c" }

const FILES: ReadonlyArray<ReviewBoardFile> = [A_FILE, { id: 8, destFile: "/trunk/src/b.c" }, { id: 9, destFile: "branches/x/src/a.c" }]

const SVN = { revision: 2, basedir: "/trunk" }

const row = (number: number, before: number | "", after: number | "", html: string) => [number, before, html, [], after, html, [], false]

const DIFF_DATA = JSON.stringify({
  diff_data: {
    chunks: [
      { change: "equal", lines: [row(1, 1, 1, "int a;")] },
      { change: "insert", lines: [row(2, "", 2, "int &lt;b&gt; = &quot;x&quot; &amp; &#x27;y&#39;;")] },
      { change: "equal", lines: [row(3, 2, 3, "int c;")] },
      { change: "delete", lines: [row(4, 3, "", "int x;")] },
      { change: "equal", lines: [row(5, 4, 4, "int d;")] }
    ]
  }
})

const rows = (): ReadonlyArray<PatchedRow> => {
  const read = readPatchedRows(DIFF_DATA)
  assert(Result.isSuccess(read))

  return read.success
}

const target = (findings: ReadonlyArray<Finding>) => ({ fileId: 7, path: "src/a.c", contents: AFTER, findings })

const diffsFailure = (text: string) => Result.getFailure(readPage(text, "diffs", readDiff))

const filesFailure = (text: string) => Result.getFailure(readPage(text, "files", readFile))

describe("Review Boardの応答を読む", () => {
  it("差分の一覧を読み、basedirが無い差分はリポジトリの直下として扱う", () => {
    const text = JSON.stringify({ diffs: [{ revision: 3, basedir: null }], total_results: 3 })

    expect(readPage(text, "diffs", readDiff)).toStrictEqual(Result.succeed({ items: [{ revision: 3, basedir: "" }], total: 3 }))
  })

  it("ファイルの一覧からidと変更後のパスを読む", () => {
    const text = JSON.stringify({ files: [{ id: 7, dest_file: "trunk/src/a.c", source_file: "trunk/src/a.c" }], total_results: 1 })

    expect(readPage(text, "files", readFile)).toStrictEqual(Result.succeed({ items: [{ id: 7, destFile: "trunk/src/a.c" }], total: 1 }))
  })

  it("応答が想定と違えば、どの項目が違うかを示す", () => {
    expect(Option.getOrUndefined(diffsFailure("<html>"))).toMatch(/^応答: JSONとして読めません/u)
    expect([
      diffsFailure("[]"),
      diffsFailure(JSON.stringify({ diffs: [] })),
      diffsFailure(JSON.stringify({ diffs: [{ revision: 0 }], total_results: 1 })),
      diffsFailure(JSON.stringify({ diffs: [{ revision: 1, basedir: 2 }], total_results: 1 })),
      filesFailure(JSON.stringify({ files: [{ dest_file: "a" }], total_results: 1 })),
      filesFailure(JSON.stringify({ files: [{ id: 1 }], total_results: 1 })),
      Result.getFailure(readPatchedRows("[]")),
      Result.getFailure(readPatchedRows(JSON.stringify({}))),
      Result.getFailure(readPatchedRows(JSON.stringify({ diff_data: {} }))),
      Result.getFailure(readPatchedRows(JSON.stringify({ diff_data: { chunks: [{}] } }))),
      Result.getFailure(readPatchedRows(JSON.stringify({ diff_data: { chunks: [{ lines: [["x"]] }] } }))),
      Result.getFailure(readPatchedRows(JSON.stringify({ diff_data: { chunks: [{ lines: [[1, 1, "", [], "2"]] }] } }))),
      Result.getFailure(readPatchedRows(JSON.stringify({ diff_data: { chunks: [{ lines: [[1, 1, "", [], 1, null]] }] } }))),
      Result.getFailure(readCreatedReview("[]")),
      Result.getFailure(readCreatedReview(JSON.stringify({}))),
      Result.getFailure(readCreatedReview(JSON.stringify({ review: {} })))
    ]).toStrictEqual([
      Option.some("応答: オブジェクトではありません"),
      Option.some("total_results: 0以上の整数ではありません"),
      Option.some("diffs[0].revision: 1以上の整数ではありません"),
      Option.some("diffs[0].basedir: 文字列ではありません"),
      Option.some("files[0].id: 1以上の整数ではありません"),
      Option.some("files[0].dest_file: 文字列ではありません"),
      Option.some("応答: オブジェクトではありません"),
      Option.some("diff_data: オブジェクトではありません"),
      Option.some("diff_data.chunks: 配列ではありません"),
      Option.some("diff_data.chunks[0].lines: 配列ではありません"),
      Option.some("diff_data.chunks[0].lines[0][0]: 1以上の整数ではありません"),
      Option.some("diff_data.chunks[0].lines[0][4]: 1以上の整数ではありません"),
      Option.some("diff_data.chunks[0].lines[0][5]: 文字列ではありません"),
      Option.some("応答: オブジェクトではありません"),
      Option.some("review: オブジェクトではありません"),
      Option.some("review.id: 1以上の整数ではありません")
    ])
  })

  it("失敗の応答から、Review Boardが書いた理由を読む", () => {
    expect([
      readFailure(JSON.stringify({ stat: "fail", err: { code: 100, msg: "Object does not exist" } })),
      readFailure(JSON.stringify({ stat: "fail" })),
      readFailure(JSON.stringify({ err: {} })),
      readFailure("<html>")
    ]).toStrictEqual(["Object does not exist", undefined, undefined, undefined])
  })

  it("差分の表示の行から、変更後のファイルにある行だけを読む", () => {
    expect(rows().map(({ row: at, line }) => [at, line])).toStrictEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [5, 4]
    ])
  })
})

describe("commentTargets", () => {
  it("SVNのbasedirを除いたパスで結果ファイルのファイルと突き合わせ、同じファイルの指摘をまとめる", () => {
    const first = finding()
    const second = finding({ guid: findingGuid(1), region: { startLine: 1 } })
    const third = finding({ guid: findingGuid(2), artifactIndex: 2, region: { startLine: 1 } })

    expect(commentTargets(diffRun([first, second, third]), SVN, FILES)).toStrictEqual({
      ok: true,
      value: [
        { fileId: 7, path: "src/a.c", contents: AFTER, findings: [first, second] },
        { fileId: 8, path: "src/b.c", contents: "b\n", findings: [third] }
      ]
    })
  })

  it("パスのレビューの結果は投稿しない", () => {
    expect(commentTargets(checkedRun({ ...record, findings: [], kind: "paths", targets: [], files: [] }), SVN, FILES)).toStrictEqual({
      ok: false,
      errors: ["差分のレビュー結果ではありません。Review Boardには差分のレビュー結果だけを投稿できます"]
    })
  })

  it("レビュー依頼の差分に無いファイルの指摘があれば、差分にあるファイルを挙げて止める", () => {
    expect(commentTargets(diffRun([finding({ artifactIndex: 2 })]), SVN, [A_FILE, { id: 10, destFile: "trunk/README" }])).toStrictEqual({
      ok: false,
      errors: ["src/b.c: Review Boardのレビュー依頼の差分(リビジョン2)にありません。差分にあるファイル: src/a.c, README"]
    })
  })

  it("変更前のファイルに付いた指摘は投稿しない", () => {
    expect(commentTargets(diffRun([finding({ artifactIndex: 0 })]), SVN, FILES)).toStrictEqual({
      ok: false,
      errors: ["artifacts[0]: 指摘が変更後のファイルに付いていません"]
    })
  })

  it("basedirの外のファイルは、名前の頭が同じでも突き合わせない", () => {
    const result = commentTargets(diffRun([finding()]), SVN, [A_FILE, { id: 9, destFile: "trunk-src/a.c" }])
    assert(result.ok)
    expect(result.value.map(({ fileId }) => fileId)).toStrictEqual([7])
  })

  it("basedirとdest_fileの前後のスラッシュの数が違っても突き合わせる", () => {
    const result = commentTargets(diffRun([finding()]), { revision: 2, basedir: "/trunk//" }, [{ id: 7, destFile: "//trunk/src/a.c" }])
    assert(result.ok)
    expect(result.value.map(({ fileId }) => fileId)).toStrictEqual([7])
  })

  it("Gitのようにbasedirが空ならdest_fileをそのまま使う", () => {
    const result = commentTargets(diffRun([finding()]), { revision: 1, basedir: "" }, [{ id: 3, destFile: "src/a.c" }])
    assert(result.ok)
    expect(result.value.map(({ fileId }) => fileId)).toStrictEqual([3])
  })
})

describe("commentsFor", () => {
  it("指摘の行を差分の表示の行に直し、削除された行をはさむ範囲も1つのコメントにする", () => {
    expect(commentsFor(target([finding({ region: { startLine: 3, endLine: 4 } })]), rows(), record.rules)).toStrictEqual({
      ok: true,
      value: [{ fileId: 7, firstLine: 3, numLines: 3, text: "名前が短い\n\n観点: 命名規則", issueOpened: true }]
    })
  })

  it("HTMLの文字参照を戻してから結果ファイルの行と比べ、noteは課題を開かない", () => {
    const result = commentsFor(target([finding({ level: "note", region: { startLine: 2 } })]), rows(), record.rules)
    assert(result.ok)
    expect(result.value.map(({ firstLine, issueOpened }) => [firstLine, issueOpened])).toStrictEqual([[2, false]])
  })

  it("終わりの列が1の範囲は、終わりの行を含めない", () => {
    const result = commentsFor(target([finding({ region: { startLine: 1, endLine: 2, endColumn: 1 } })]), rows(), record.rules)
    assert(result.ok)
    expect(result.value.map(({ numLines }) => numLines)).toStrictEqual([1])
  })

  it("差分に無い行の指摘があれば止める", () => {
    expect(commentsFor(target([finding({ region: { startLine: 9 } })]), rows(), record.rules)).toStrictEqual({
      ok: false,
      errors: ["src/a.c: 9行目が、Review Boardの差分にありません"]
    })
  })

  it("範囲の一部の行だけが差分に無くても止める", () => {
    expect(commentsFor(target([finding({ region: { startLine: 4, endLine: 6 } })]), rows(), record.rules)).toStrictEqual({
      ok: false,
      errors: ["src/a.c: 5〜6行目が、Review Boardの差分にありません"]
    })
  })

  it("終わりの行がとても大きい範囲も、差分に無い行を範囲で挙げて止める", () => {
    expect(commentsFor(target([finding({ region: { startLine: 3, endLine: 4_294_967_297 } })]), rows(), record.rules)).toStrictEqual({
      ok: false,
      errors: ["src/a.c: 5〜4294967297行目が、Review Boardの差分にありません"]
    })
  })

  it("差分の表示の行の並びが前後していても、変更後の行の順で範囲を決める", () => {
    const result = commentsFor(target([finding({ region: { startLine: 3, endLine: 4 } })]), rows().toReversed(), record.rules)
    assert(result.ok)
    expect(result.value.map(({ firstLine, numLines }) => [firstLine, numLines])).toStrictEqual([[3, 3]])
  })

  it("改行がCRLFのファイルも、行の内容を比べられる", () => {
    const result = commentsFor({ ...target([finding()]), contents: AFTER.replaceAll("\n", "\r\n") }, rows(), record.rules)
    assert(result.ok)
    expect(result.value.map(({ firstLine }) => firstLine)).toStrictEqual([3])
  })

  it("行の内容が結果ファイルと違えば、別の差分でレビュー依頼を作ったとみなして止める", () => {
    const changed = { ...target([finding({ region: { startLine: 3, endLine: 4 } })]), contents: "int a;\nint b;\nint z;\nint y;\n" }

    expect(commentsFor(changed, rows(), record.rules)).toStrictEqual({
      ok: false,
      errors: [
        "src/a.c: 3, 4行目の内容が、Review Boardの差分と結果ファイルで違います。レビューした差分と同じ差分でレビュー依頼を作ってください"
      ]
    })
  })
})
