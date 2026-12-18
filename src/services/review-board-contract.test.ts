import { assert, describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Option } from "effect"
import { renderSarif, type Finding, type Level, type ReviewRun } from "../core/review-run.ts"
import { testLayer } from "../layers/test/index.ts"
import { reviewBoardApiLayer, SentRequests } from "../layers/test/review-board.ts"
import { checkedRun, findingGuid, replyFrom, RUN_GUID } from "../layers/test/runs.ts"
import { DraftReviewExists, NotPostable, ReviewBoardRequestFailed } from "./errors.ts"
import type { ApiReply } from "./ports.ts"
import { postToReviewBoard } from "./review-board.ts"

const RESULT = ".review-history/20261213-073503-e688.reviewdesk.sarif"
const REQUEST = "/review-requests/5"
const AFTER = "int a;\nint b;\nint c;\n"

const ok = (text: string, status = 200): ApiReply => ({ status, text })

const row = (line: number, html: string) => [line, "", "", [], line, html, [], false]

const rows = (htmls: ReadonlyArray<string>) => htmls.map((html, at) => row(at + 1, html))

const diffData = (htmls: ReadonlyArray<string>) => ok(JSON.stringify({ diff_data: { chunks: [{ lines: rows(htmls) }] } }))

const MATCHING = ["int a;", "int b;", "int c;"]

const draft = `GET ${REQUEST}/reviews/draft/`
const created = `POST ${REQUEST}/reviews/`
const commented = `POST ${REQUEST}/reviews/31/diff-comments/`
const published = `PUT ${REQUEST}/reviews/31/`
const deleted = `DELETE ${REQUEST}/reviews/31/`

const server = {
  [`GET ${REQUEST}/diffs/?start=0&max-results=1`]: ok(JSON.stringify({ diffs: [{ revision: 1, basedir: "/trunk" }], total_results: 1 })),
  [`GET ${REQUEST}/diffs/1/files/?start=0&max-results=200`]: ok(
    JSON.stringify({ files: [{ id: 7, dest_file: "trunk/src/a.c" }], total_results: 1 })
  ),
  [`GET ${REQUEST}/diffs/1/files/7/`]: diffData(MATCHING),
  [created]: ok(JSON.stringify({ review: { id: 31 } }), 201),
  [commented]: ok(JSON.stringify({ diff_comment: { id: 1 } }), 201),
  [published]: ok(JSON.stringify({ review: { id: 31, public: true } })),
  [deleted]: { status: 204, text: "" }
} satisfies Readonly<Record<string, ApiReply | ReadonlyArray<ApiReply>>>

const finding = (startLine: number, level: Level = "warning", replies: Finding["replies"] = []): Finding => ({
  guid: findingGuid(startLine),
  replies,
  ruleId: "naming",
  level,
  message: `${startLine}行目の指摘`,
  artifactIndex: 0,
  region: { startLine }
})

const resultOf = (findings: ReadonlyArray<Finding>): string => {
  const run: ReviewRun = checkedRun({
    guid: RUN_GUID,
    tool: { name: "reviewdesk", version: "0.1.0" },
    startTime: "2026-12-13T07:35:03.000Z",
    endTime: "2026-12-13T07:40:00.000Z",
    successful: true,
    rules: [{ id: "naming", shortDescription: "命名規則", fullDescription: "名前が役割を表すかを見る。" }],
    criteria: { folder: "review-criteria", documents: [{ ruleId: "naming", body: "# 命名規則\n" }], unfinished: [] },
    artifacts: [{ side: "after", path: "src/a.c", contents: AFTER }],
    findings,
    kind: "diff",
    diff: {
      before: { revision: { repositoryUri: "svn://example/repo", revisionId: "10" } },
      after: { workingTree: "" },
      changes: [{ status: "added", before: null, after: "src/a.c" }],
      pairs: [{ status: "added", before: null, after: 0 }]
    }
  })

  return renderSarif(run)
}

const post = (findings: ReadonlyArray<Finding>, routes: Readonly<Record<string, ApiReply | ReadonlyArray<ApiReply>>> = server) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(postToReviewBoard({ reviewRequest: 5, resultFile: RESULT }))
    const sent = yield* (yield* SentRequests).read
    const lines = sent.map((request) => `${request.method} ${request.path}`)

    return {
      exit,
      lines,
      writes: lines.filter((line) => !line.startsWith("GET")),
      forms: sent.flatMap((request) => (request.form === undefined ? [] : [request.form]))
    }
  }).pipe(Effect.provide(Layer.merge(testLayer({ files: { [RESULT]: resultOf(findings) } }), reviewBoardApiLayer(routes))))

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

const THREE = [finding(1), finding(2), finding(3)]

const SECOND_COMMENT_FAILS = [
  ok(JSON.stringify({ diff_comment: { id: 1 } }), 201),
  ok(JSON.stringify({ err: { code: 105, msg: "Invalid form data" } }), 400)
]

const ABORTS = [
  {
    label: "APIトークンのユーザーの下書きのレビューが既にある",
    routes: { ...server, [draft]: ok(JSON.stringify({ review: { id: 30 } })) },
    tag: "DraftReviewExists",
    writes: []
  },
  {
    label: "2件目の指摘の行の内容が、差分ビューアの行と食い違う",
    routes: { ...server, [`GET ${REQUEST}/diffs/1/files/7/`]: diffData(["int a;", "int B;", "int c;"]) },
    tag: "NotPostable",
    writes: []
  },
  {
    label: "3件目の指摘の行が、差分ビューアに無い",
    routes: { ...server, [`GET ${REQUEST}/diffs/1/files/7/`]: diffData(["int a;", "int b;"]) },
    tag: "NotPostable",
    writes: []
  },
  {
    label: "指摘のファイルが、レビュー依頼の差分に無い",
    routes: {
      ...server,
      [`GET ${REQUEST}/diffs/1/files/?start=0&max-results=200`]: ok(
        JSON.stringify({ files: [{ id: 8, dest_file: "trunk/other.c" }], total_results: 1 })
      )
    },
    tag: "NotPostable",
    writes: []
  },
  {
    label: "3件のコメントの途中の2件目で、APIがエラーを返す",
    routes: { ...server, [commented]: SECOND_COMMENT_FAILS },
    tag: "ReviewBoardRequestFailed",
    writes: [created, commented, commented, deleted]
  },
  {
    label: "レビューの公開で、APIがエラーを返す",
    routes: { ...server, [published]: ok(JSON.stringify({ err: { code: 101, msg: "denied" } }), 403) },
    tag: "ReviewBoardRequestFailed",
    writes: [created, commented, commented, commented, published, deleted]
  }
] as const

describe("Review Boardへの投稿の契約: 中断と原子性", () => {
  it.effect.each(ABORTS.map((abort) => [abort.label, abort] as const))(
    "%s時は、決めた失敗で止まり、作った下書きのレビューを全て消す",
    ([, { routes, tag, writes }]) =>
      Effect.gen(function* () {
        const result = yield* post(THREE, routes)

        expect(failureOf(result.exit)?._tag).toBe(tag)
        expect(result.writes).toStrictEqual(writes)
        expect(result.writes.filter((line) => line === deleted).length).toBe(result.writes.filter((line) => line === created).length)
      })
  )

  it.effect("既にある下書きのレビューには、どの要求も送らない", () =>
    Effect.gen(function* () {
      const result = yield* post(THREE, { ...server, [draft]: ok(JSON.stringify({ review: { id: 30 } })) })

      expect(result.lines).toStrictEqual([draft])
      expect(failureOf(result.exit)).toStrictEqual(new DraftReviewExists({ reviewRequest: 5 }))
    })
  )

  it.effect("途中のコメントの失敗は、失敗した要求とAPIの理由を挙げる", () =>
    Effect.gen(function* () {
      const result = yield* post(THREE, { ...server, [commented]: SECOND_COMMENT_FAILS })

      expect(failureOf(result.exit)).toStrictEqual(new ReviewBoardRequestFailed({ request: commented, detail: "400 Invalid form data" }))
    })
  )

  it.effect("差分に付けられない指摘は、1件も付けずに、全て挙げて止める", () =>
    Effect.gen(function* () {
      const result = yield* post(THREE, { ...server, [`GET ${REQUEST}/diffs/1/files/7/`]: diffData(["int a;"]) })

      expect(failureOf(result.exit)).toStrictEqual(
        new NotPostable({
          errors: ["src/a.c: 2行目が、Review Boardの差分にありません", "src/a.c: 3行目が、Review Boardの差分にありません"]
        })
      )
    })
  )
})

describe("Review Boardへの投稿の契約: 成功", () => {
  it.effect("全ての指摘を、1つの下書きのレビューにコメントとして付け、公開する", () =>
    Effect.gen(function* () {
      const result = yield* post(THREE)

      expect(result.exit).toStrictEqual(Exit.succeed({ reviewRequest: 5, diffRevision: 1, comments: 3 }))
      expect(result.writes).toStrictEqual([created, commented, commented, commented, published])
    })
  )

  it.effect("errorとwarningは課題を開き、noteは開かない", () =>
    Effect.gen(function* () {
      const result = yield* post([finding(1, "error"), finding(2, "warning"), finding(3, "note")])
      assert(Exit.isSuccess(result.exit))

      expect(result.forms.flatMap((form) => ("issue_opened" in form ? [form["issue_opened"]] : []))).toStrictEqual([
        "true",
        "true",
        "false"
      ])
    })
  )

  it.effect("指摘の状態は見ず、予定なしとしてクローズした指摘も、結果ファイルにある指摘として付ける", () =>
    Effect.gen(function* () {
      const dismissed = [
        replyFrom({
          id: "00000104-0000-4000-8000-000000000000",
          time: "2026-12-13T08:00:00.000Z",
          author: { name: "suzuki", kind: "person" },
          action: "dismiss",
          text: "仕様どおり。"
        })
      ]

      const result = yield* post([finding(1, "warning", dismissed), finding(2)])

      expect(result.exit).toStrictEqual(Exit.succeed({ reviewRequest: 5, diffRevision: 1, comments: 2 }))
    })
  )
})
