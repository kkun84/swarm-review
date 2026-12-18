import { Effect, Result } from "effect"
import type { Read } from "../core/json-reader.ts"
import {
  commentsFor,
  commentTargets,
  readCreatedReview,
  readDiff,
  readFailure,
  readFile,
  readPage,
  readPatchedRows,
  type DiffComment,
  type ReviewBoardFile
} from "../core/review-board.ts"
import { DraftReviewExists, NotPostable, ReviewBoardRequestFailed, type ReviewBoardError } from "./errors.ts"
import { FileStore, ReviewBoardApi, type ApiRequest } from "./ports.ts"
import { loadRun } from "./result-file.ts"

interface ReviewBoardPost {
  readonly reviewRequest: number
  readonly resultFile: string
}

export interface ReviewBoardPosted {
  readonly reviewRequest: number
  readonly diffRevision: number
  readonly comments: number
}

const JSON_TYPE = "application/json"
const DIFF_DATA = "application/vnd.reviewboard.org.diff.data+json"
const PAGE_SIZE = 200
const NOT_FOUND = 404
const FAILURE_PREVIEW = 200

const isOk = (status: number): boolean => status >= 200 && status < 300

const describe = (request: ApiRequest): string => `${request.method} ${request.path}`

const failed = (request: ApiRequest, status: number, text: string): ReviewBoardRequestFailed =>
  new ReviewBoardRequestFailed({ request: describe(request), detail: `${status} ${readFailure(text) ?? text.slice(0, FAILURE_PREVIEW)}` })

const expectOk = Effect.fn("expectOk")(function* (request: ApiRequest) {
  const reply = yield* (yield* ReviewBoardApi).send(request)

  return isOk(reply.status) ? reply.text : yield* failed(request, reply.status, reply.text)
})

const fetchJson = Effect.fn("fetchJson")(function* <A>(request: ApiRequest, read: (text: string) => Read<A>) {
  const parsed = read(yield* expectOk(request))

  return Result.isSuccess(parsed)
    ? parsed.success
    : yield* new ReviewBoardRequestFailed({ request: describe(request), detail: `応答を読めません: ${parsed.failure}` })
})

const get = (path: string, accept = JSON_TYPE): ApiRequest => ({ method: "GET", path, accept })

const page = (path: string, start: number, size: number): ApiRequest => get(`${path}?start=${start}&max-results=${size}`)

const latestDiff = Effect.fn("latestDiff")(function* (reviewRequest: number) {
  const path = `/review-requests/${reviewRequest}/diffs/`
  const { total } = yield* fetchJson(page(path, 0, 1), (text) => readPage(text, "diffs", readDiff))
  const [diff] = total === 0 ? [] : (yield* fetchJson(page(path, total - 1, 1), (text) => readPage(text, "diffs", readDiff))).items

  return (
    diff ??
    (yield* new NotPostable({
      errors: [`レビュー依頼${reviewRequest}に公開された差分がありません。差分を付けてレビュー依頼を公開してください`]
    }))
  )
})

const readFiles = (text: string) => readPage(text, "files", readFile)

const allFiles = Effect.fn("allFiles")(function* (reviewRequest: number, revision: number) {
  const path = `/review-requests/${reviewRequest}/diffs/${revision}/files/`
  const first = yield* fetchJson(page(path, 0, PAGE_SIZE), readFiles)
  const starts = Array.from({ length: Math.max(0, Math.ceil(first.total / PAGE_SIZE) - 1) }, (_, at) => (at + 1) * PAGE_SIZE)
  const rest = yield* Effect.forEach(starts, (start) => fetchJson(page(path, start, PAGE_SIZE), readFiles))

  return [first, ...rest].flatMap((part): ReadonlyArray<ReviewBoardFile> => part.items)
})

const ensureNoDraft = Effect.fn("ensureNoDraft")(function* (reviewRequest: number) {
  const request = get(`/review-requests/${reviewRequest}/reviews/draft/`)
  const reply = yield* (yield* ReviewBoardApi).send(request)

  return yield* reply.status === NOT_FOUND
    ? Effect.void
    : Effect.fail(isOk(reply.status) ? new DraftReviewExists({ reviewRequest }) : failed(request, reply.status, reply.text))
})

const planComments = Effect.fn("planComments")(function* (options: ReviewBoardPost) {
  const run = yield* loadRun(options.resultFile)
  const diff = yield* latestDiff(options.reviewRequest)
  const files = yield* allFiles(options.reviewRequest, diff.revision)
  const targets = commentTargets(run, diff, files)

  if (!targets.ok) {
    return yield* new NotPostable({ errors: targets.errors })
  }

  const filesPath = `/review-requests/${options.reviewRequest}/diffs/${diff.revision}/files`

  const planned = yield* Effect.forEach(targets.value, (target) =>
    Effect.map(fetchJson(get(`${filesPath}/${target.fileId}/`, DIFF_DATA), readPatchedRows), (rows) => commentsFor(target, rows, run.rules))
  )

  const errors = planned.flatMap((result) => (result.ok ? [] : result.errors))

  if (errors.length > 0) {
    return yield* new NotPostable({ errors })
  }

  return { revision: diff.revision, comments: planned.flatMap((result) => (result.ok ? result.value : [])) }
})

const commentForm = (comment: DiffComment) => ({
  filediff_id: String(comment.fileId),
  first_line: String(comment.firstLine),
  num_lines: String(comment.numLines),
  text: comment.text,
  text_type: "plain",
  issue_opened: String(comment.issueOpened)
})

const publishReview = Effect.fn("publishReview")(function* (reviewRequest: number, comments: ReadonlyArray<DiffComment>) {
  const reviews = `/review-requests/${reviewRequest}/reviews/`
  const review = yield* fetchJson({ method: "POST", path: reviews, accept: JSON_TYPE, form: {} }, readCreatedReview)
  const draft = `${reviews}${review}/`

  const fill = Effect.gen(function* () {
    yield* Effect.forEach(comments, (comment) =>
      expectOk({ method: "POST", path: `${draft}diff-comments/`, accept: JSON_TYPE, form: commentForm(comment) })
    )
    yield* expectOk({ method: "PUT", path: draft, accept: JSON_TYPE, form: { public: "true" } })
  })

  yield* fill.pipe(
    Effect.tapError(() =>
      expectOk({ method: "DELETE", path: draft, accept: JSON_TYPE }).pipe(Effect.catchTag("ReviewBoardRequestFailed", () => Effect.void))
    )
  )
})

export const postToReviewBoard = Effect.fn("postToReviewBoard")(function* (options: ReviewBoardPost) {
  yield* ensureNoDraft(options.reviewRequest)
  const { revision, comments } = yield* planComments(options)

  if (comments.length > 0) {
    yield* publishReview(options.reviewRequest, comments)
  }

  return { reviewRequest: options.reviewRequest, diffRevision: revision, comments: comments.length } satisfies ReviewBoardPosted
}) satisfies (options: ReviewBoardPost) => Effect.Effect<ReviewBoardPosted, ReviewBoardError, FileStore | ReviewBoardApi>
