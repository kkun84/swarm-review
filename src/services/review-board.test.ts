import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Option } from "effect"
import { renderSarif, type Finding, type ReviewRun } from "../core/review-run.ts"
import { testLayer } from "../layers/test/index.ts"
import { reviewBoardApiLayer, SentRequests } from "../layers/test/review-board.ts"
import { checkedRun, findingGuid, RUN_GUID } from "../layers/test/runs.ts"
import { DraftReviewExists, InvalidResultFile, NotPostable, ReviewBoardRequestFailed } from "./errors.ts"
import type { ApiReply } from "./ports.ts"
import { postToReviewBoard } from "./review-board.ts"

const RESULT = ".review-history/20261213-073503-e688.reviewdesk.sarif"
const AFTER = "int a;\nint b;\nint c;\n"

const run = (findings: ReadonlyArray<Finding>): ReviewRun =>
  checkedRun({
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

const finding = (startLine: number): Finding => ({
  guid: findingGuid(startLine),
  replies: [],
  ruleId: "naming",
  level: "warning",
  message: "名前が短い",
  artifactIndex: 0,
  region: { startLine }
})

const ok = (text: string, status = 200): ApiReply => ({ status, text })

const row = (line: number, html: string) => [line, "", "", [], line, html, [], false]

const REQUEST = "/review-requests/5"

const SERVER = {
  [`GET ${REQUEST}/diffs/?start=0&max-results=1`]: ok(JSON.stringify({ diffs: [{ revision: 1, basedir: "/trunk" }], total_results: 2 })),
  [`GET ${REQUEST}/diffs/?start=1&max-results=1`]: ok(JSON.stringify({ diffs: [{ revision: 2, basedir: "/trunk" }], total_results: 2 })),
  [`GET ${REQUEST}/diffs/2/files/?start=0&max-results=200`]: ok(
    JSON.stringify({ files: [{ id: 7, dest_file: "trunk/src/a.c" }], total_results: 1 })
  ),
  [`GET ${REQUEST}/diffs/2/files/7/`]: ok(JSON.stringify({ diff_data: { chunks: [{ lines: [row(1, "int a;"), row(2, "int b;")] }] } })),
  [`POST ${REQUEST}/reviews/`]: ok(JSON.stringify({ review: { id: 31 } }), 201),
  [`POST ${REQUEST}/reviews/31/diff-comments/`]: ok(JSON.stringify({ diff_comment: { id: 1 } }), 201),
  [`PUT ${REQUEST}/reviews/31/`]: ok(JSON.stringify({ review: { id: 31, public: true } })),
  [`DELETE ${REQUEST}/reviews/31/`]: { status: 204, text: "" }
} satisfies Readonly<Record<string, ApiReply>>

const post = (findings: ReadonlyArray<Finding>, routes: Readonly<Record<string, ApiReply>> = SERVER, result = renderSarif(run(findings))) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(postToReviewBoard({ reviewRequest: 5, resultFile: RESULT }))
    const sent = yield* (yield* SentRequests).read

    return {
      exit,
      sent: sent.map((request) => `${request.method} ${request.path}`),
      accepts: new Set(sent.map((request) => `${request.path.replace(/\?.*/u, "")} ${request.accept}`)),
      forms: sent.flatMap((request) => (request.form === undefined ? [] : [request.form]))
    }
  }).pipe(Effect.provide(Layer.merge(testLayer({ files: { [RESULT]: result } }), reviewBoardApiLayer(routes))))

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

describe("postToReviewBoard", () => {
  it.effect("最新の差分のリビジョンに指摘をコメントとして付け、レビューを公開する", () =>
    Effect.gen(function* () {
      const { exit, sent, accepts, forms } = yield* post([finding(2)])

      expect(exit).toStrictEqual(Exit.succeed({ reviewRequest: 5, diffRevision: 2, comments: 1 }))
      expect(sent.filter((request) => !request.startsWith("GET"))).toStrictEqual([
        `POST ${REQUEST}/reviews/`,
        `POST ${REQUEST}/reviews/31/diff-comments/`,
        `PUT ${REQUEST}/reviews/31/`
      ])
      expect(forms).toStrictEqual([
        {},
        {
          filediff_id: "7",
          first_line: "2",
          num_lines: "1",
          text: "名前が短い\n\n観点: 命名規則",
          text_type: "plain",
          issue_opened: "true"
        },
        { public: "true" }
      ])
      expect(accepts).toStrictEqual(
        new Set([
          `${REQUEST}/reviews/draft/ application/json`,
          `${REQUEST}/diffs/ application/json`,
          `${REQUEST}/diffs/2/files/ application/json`,
          `${REQUEST}/diffs/2/files/7/ application/vnd.reviewboard.org.diff.data+json`,
          `${REQUEST}/reviews/ application/json`,
          `${REQUEST}/reviews/31/diff-comments/ application/json`,
          `${REQUEST}/reviews/31/ application/json`
        ])
      )
    })
  )

  it.effect("差分のファイルが200件を超えれば、次のページも読む", () =>
    Effect.gen(function* () {
      const others = Array.from({ length: 200 }, (_, at) => ({ id: 100 + at, dest_file: `trunk/other/${at}.c` }))

      const { exit } = yield* post([finding(2)], {
        ...SERVER,
        [`GET ${REQUEST}/diffs/2/files/?start=0&max-results=200`]: ok(JSON.stringify({ files: others, total_results: 201 })),
        [`GET ${REQUEST}/diffs/2/files/?start=200&max-results=200`]: ok(
          JSON.stringify({ files: [{ id: 7, dest_file: "trunk/src/a.c" }], total_results: 201 })
        )
      })

      expect(exit).toStrictEqual(Exit.succeed({ reviewRequest: 5, diffRevision: 2, comments: 1 }))
    })
  )
})

describe("postToReviewBoardが投稿しない時", () => {
  it.effect("レビュー依頼に差分が無ければ、何も送らずに止める", () =>
    Effect.gen(function* () {
      const { exit } = yield* post([finding(2)], {
        ...SERVER,
        [`GET ${REQUEST}/diffs/?start=0&max-results=1`]: ok(JSON.stringify({ diffs: [], total_results: 0 }))
      })

      expect(failureOf(exit)).toStrictEqual(
        new NotPostable({ errors: ["レビュー依頼5に公開された差分がありません。差分を付けてレビュー依頼を公開してください"] })
      )
    })
  )

  it.effect("応答を読めなければ、どの要求の応答かを示して止める", () =>
    Effect.gen(function* () {
      const { exit } = yield* post([finding(2)], { ...SERVER, [`GET ${REQUEST}/diffs/?start=0&max-results=1`]: ok("[]") })

      expect(failureOf(exit)).toStrictEqual(
        new ReviewBoardRequestFailed({
          request: `GET ${REQUEST}/diffs/?start=0&max-results=1`,
          detail: "応答を読めません: 応答: オブジェクトではありません"
        })
      )
    })
  )

  it.effect("下書きのレビューを確かめられなければ、何も送らずに止める", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* post([finding(2)], {
        ...SERVER,
        [`GET ${REQUEST}/reviews/draft/`]: ok(JSON.stringify({ err: { code: 101, msg: "You don't have permission for this" } }), 403)
      })

      expect(failureOf(exit)).toStrictEqual(
        new ReviewBoardRequestFailed({ request: `GET ${REQUEST}/reviews/draft/`, detail: "403 You don't have permission for this" })
      )
      expect(sent).toStrictEqual([`GET ${REQUEST}/reviews/draft/`])
    })
  )

  it.effect("指摘が無ければレビューを作らない", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* post([])

      expect(exit).toStrictEqual(Exit.succeed({ reviewRequest: 5, diffRevision: 2, comments: 0 }))
      expect(sent.every((request) => request.startsWith("GET"))).toBe(true)
    })
  )

  it.effect("APIトークンのユーザーの下書きのレビューがあれば、何も送らずに止める", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* post([finding(2)], {
        ...SERVER,
        [`GET ${REQUEST}/reviews/draft/`]: ok(JSON.stringify({ review: { id: 30 } }))
      })

      expect(failureOf(exit)).toStrictEqual(new DraftReviewExists({ reviewRequest: 5 }))
      expect(sent).toStrictEqual([`GET ${REQUEST}/reviews/draft/`])
    })
  )

  it.effect("差分に付けられない指摘が1つでもあれば、レビューを作らない", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* post([finding(2), finding(3)])

      expect(failureOf(exit)).toStrictEqual(new NotPostable({ errors: ["src/a.c: 3行目が、Review Boardの差分にありません"] }))
      expect(sent.every((request) => request.startsWith("GET"))).toBe(true)
    })
  )

  it.effect("コメントを付けられなければ、作った下書きのレビューを消す", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* post([finding(2)], {
        ...SERVER,
        [`POST ${REQUEST}/reviews/31/diff-comments/`]: ok(JSON.stringify({ err: { code: 105, msg: "Invalid form data" } }), 400)
      })

      expect(failureOf(exit)).toStrictEqual(
        new ReviewBoardRequestFailed({ request: `POST ${REQUEST}/reviews/31/diff-comments/`, detail: "400 Invalid form data" })
      )
      expect(sent.slice(-2)).toStrictEqual([`POST ${REQUEST}/reviews/31/diff-comments/`, `DELETE ${REQUEST}/reviews/31/`])
    })
  )

  it.effect("結果ファイルとして読めなければ、Review Boardに何も送らない", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* post([], SERVER, "{}")

      expect(failureOf(exit)).toBeInstanceOf(InvalidResultFile)
      expect(sent).toStrictEqual([`GET ${REQUEST}/reviews/draft/`])
    })
  )
})
