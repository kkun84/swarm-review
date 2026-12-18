import { DateTime, Effect, Result, Semaphore } from "effect"
import { findingTable, toCsv } from "../core/finding-table.ts"
import { parseSarif } from "../core/parse-run.ts"
import type { AuthorInput, Reply, ResponseActionKind } from "../core/finding-response.ts"
import {
  addParsedReply,
  findingViews,
  mergeParsedReplies,
  openCount,
  parseRunLog,
  REPLY_ID_BYTES,
  replyFailureMessage,
  replyIdFrom,
  type CurrentFiles,
  type FindingView,
  type ParsedLog,
  type ReplyFailure,
  type Rewritten
} from "../core/replies.ts"
import type { ReviewRun } from "../core/review-run.ts"
import { decodeText } from "../core/text.ts"
import {
  ImportRejected,
  InvalidResultFile,
  MissingReplyText,
  ReplyRejected,
  type ImportError,
  type ReplyError,
  type ResultFileError
} from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"

interface FindingList {
  readonly open: number
  readonly findings: ReadonlyArray<FindingView>
}

interface ReplyRequest {
  readonly resultFile: string
  readonly guid: string
  readonly author: AuthorInput
  readonly action: ResponseActionKind
  readonly text: string
}

export interface Replied {
  readonly open: number
  readonly guid: string
  readonly reply: Reply
}

export interface Exported {
  readonly rows: number
}

interface Imported {
  readonly added: number
  readonly open: number
}

export const readResultText = Effect.fn("readResultText")(function* (file: string) {
  const decoded = decodeText(yield* (yield* FileStore).read(file))

  return Result.isSuccess(decoded) ? decoded.success : yield* new InvalidResultFile({ file, detail: decoded.failure })
})

const replace = Effect.fn("replace")(function* (file: string, text: string) {
  yield* (yield* FileStore).replace(file, new TextEncoder().encode(text))
})

const replyCount = (run: ReviewRun): number => run.findings.reduce((sum, finding) => sum + finding.replies.length, 0)

const parsedRun = (file: string, text: string): Effect.Effect<ReviewRun, InvalidResultFile> => {
  const parsed = parseSarif(text)

  return parsed.ok ? Effect.succeed(parsed.run) : Effect.fail(new InvalidResultFile({ file, detail: parsed.reason }))
}

export const loadRun = Effect.fn("loadRun")(function* (file: string) {
  return yield* parsedRun(file, yield* readResultText(file))
})

export const readCurrentFile = Effect.fn("readCurrentFile")(function* (path: string) {
  const store = yield* FileStore

  return (yield* store.exists(path)) ? Result.getOrUndefined(decodeText(yield* store.read(path))) : undefined
})

const currentFiles = Effect.fn("currentFiles")(function* (run: ReviewRun) {
  const files = new Set(findingViews(run).flatMap((view) => (view.workspaceFile === undefined ? [] : [view.workspaceFile])))

  const read = Effect.fn("readCurrent")(function* (path: string) {
    return [path, yield* readCurrentFile(path)] as const
  })

  return new Map(yield* Effect.forEach(files, read, { concurrency: 16 })) satisfies CurrentFiles
})

export const listFindings = Effect.fn("listFindings")(function* (file: string) {
  const run = yield* loadRun(file)

  return { open: openCount(run), findings: findingViews(run, yield* currentFiles(run)) } satisfies FindingList
}) satisfies (file: string) => Effect.Effect<FindingList, ResultFileError, FileStore>

export const exportTable = Effect.fn("exportTable")(function* (file: string, output: string) {
  const table = findingTable(findingViews(yield* loadRun(file)))

  yield* replace(output, toCsv(table))

  return { rows: table.length - 1 } satisfies Exported
})

interface RepliedRun extends Replied {
  readonly run: ReviewRun
}

const queues = new Map<string, Semaphore.Semaphore>()

const inQueue = <A, E, R>(file: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | FileStore> =>
  Effect.gen(function* () {
    const key = (yield* FileStore).locate(file)
    const queue = queues.get(key) ?? Semaphore.makeUnsafe(1)
    queues.set(key, queue)

    return yield* Semaphore.withPermits(queue, 1)(effect)
  })

const parsedResult = (file: string, text: string): Effect.Effect<ParsedLog, InvalidResultFile> => {
  const parsed = parseRunLog(text)

  return Result.isSuccess(parsed) ? Effect.succeed(parsed.success) : Effect.fail(new InvalidResultFile({ file, detail: parsed.failure }))
}

const commit = Effect.fn("commit")(function* <E>(file: string, rewritten: Rewritten, conflict: (detail: string) => E) {
  const merged = mergeParsedReplies(yield* parsedResult(file, yield* readResultText(file)), rewritten.text)

  if (Result.isFailure(merged)) {
    return yield* Effect.fail(conflict(merged.failure))
  }

  yield* replace(file, merged.success.text)

  return merged.success.run
})

const rejected = (file: string, failure: ReplyFailure): MissingReplyText | ReplyRejected =>
  failure.kind === "EmptyText"
    ? new MissingReplyText({ notPlanned: failure.action === "dismiss" })
    : new ReplyRejected({ file, detail: replyFailureMessage(failure) })

const addReplyTo = Effect.fn("addReplyTo")(function* (request: ReplyRequest) {
  const file = request.resultFile
  const text = yield* readResultText(file)
  const parsed = yield* parsedResult(file, text)
  const id = replyIdFrom(yield* (yield* Entropy).bytes(REPLY_ID_BYTES))
  const time = DateTime.formatIso(yield* DateTime.now)
  const updated = addParsedReply(parsed, request.guid, { id, time, author: request.author, action: request.action, text: request.text })

  if (Result.isFailure(updated)) {
    return yield* rejected(file, updated.failure)
  }

  const run = yield* commit(file, updated.success, (detail) => new ReplyRejected({ file, detail }))

  return { open: openCount(run), guid: request.guid, reply: updated.success.reply, run } satisfies RepliedRun
})

export const writeReply = Effect.fn("writeReply")(function* (request: ReplyRequest) {
  return yield* inQueue(request.resultFile, addReplyTo(request))
}) satisfies (request: ReplyRequest) => Effect.Effect<RepliedRun, ReplyError, FileStore | Entropy>

export const replyToFinding = Effect.fn("replyToFinding")(function* (request: ReplyRequest) {
  const { open, guid, reply } = yield* writeReply(request)

  return { open, guid, reply } satisfies Replied
}) satisfies (request: ReplyRequest) => Effect.Effect<Replied, ReplyError, FileStore | Entropy>

const mergeInto = Effect.fn("mergeInto")(function* (file: string, incoming: string) {
  const text = yield* readResultText(file)
  const before = yield* parsedResult(file, text)
  const merged = mergeParsedReplies(before, incoming)

  if (Result.isFailure(merged)) {
    return yield* new ImportRejected({ file, detail: merged.failure })
  }

  const run = yield* commit(file, merged.success, (detail) => new ImportRejected({ file, detail }))

  return { added: replyCount(run) - replyCount(before.run), open: openCount(run) } satisfies Imported
})

export const importReplies = Effect.fn("importReplies")(function* (file: string, incoming: string) {
  return yield* inQueue(file, mergeInto(file, incoming))
}) satisfies (file: string, incoming: string) => Effect.Effect<Imported, ImportError, FileStore>
