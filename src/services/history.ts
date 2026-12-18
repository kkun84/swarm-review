import { Array as Arr, Effect, Order, Result } from "effect"
import { parseSarif } from "../core/parse-run.ts"
import { baseName, isDirectChild, joinPath } from "../core/paths.ts"
import { isResultFile, resultId, type ReviewRun } from "../core/review-run.ts"
import { runIdTime } from "../core/run-id.ts"
import { decodeText } from "../core/text.ts"
import { NotARun } from "./errors.ts"
import { FileStore, Settings } from "./ports.ts"

export type RunEntry =
  | { readonly status: "complete"; readonly id: string; readonly file: string; readonly run: ReviewRun }
  | { readonly status: "invalid"; readonly id: string; readonly file: string; readonly reason: string }

const startedAt = (entry: RunEntry): number =>
  entry.status === "complete" ? Date.parse(entry.run.startTime) : (runIdTime(entry.id)?.getTime() ?? Number.NEGATIVE_INFINITY)

const newestFirst: Order.Order<RunEntry> = Order.flip(
  Order.combine(
    Order.mapInput(Order.Number, startedAt),
    Order.mapInput(Order.String, (entry: RunEntry) => entry.id)
  )
)

export const sortRunEntries = (runs: ReadonlyArray<RunEntry>): ReadonlyArray<RunEntry> => Arr.sort(runs, newestFirst)

export const loadRunEntry = Effect.fn("loadEntry")(function* (file: string) {
  const store = yield* FileStore
  const id = resultId(file)

  const parsed = Result.match(decodeText(yield* store.read(file)), {
    onSuccess: parseSarif,
    onFailure: (reason) => ({ ok: false, reason }) as const
  })

  return parsed.ok
    ? ({ status: "complete", id, file, run: parsed.run } satisfies RunEntry)
    : ({ status: "invalid", id, file, reason: parsed.reason } satisfies RunEntry)
})

const historyRoot = Effect.gen(function* () {
  return (yield* (yield* Settings).read).historyFolder
})

export const listRunFiles = Effect.fn("listRunFiles")(function* () {
  const store = yield* FileStore
  const root = yield* historyRoot
  const entries = yield* store.list(root)

  return entries.flatMap((entry) => (entry.type === "file" && isResultFile(entry.name) ? [joinPath(root, entry.name)] : []))
})

export const listRuns = Effect.fn("listRuns")(function* () {
  const files = yield* listRunFiles()

  const runs = yield* Effect.forEach(
    files,
    (file) =>
      loadRunEntry(file).pipe(
        Effect.catchTag("FileAccessFailed", (error) =>
          Effect.succeed<RunEntry>({ status: "invalid", id: resultId(file), file, reason: error.detail })
        )
      ),
    { concurrency: 16 }
  )

  return sortRunEntries(runs)
})

const runFile = Effect.fn("runFile")(function* (file: string) {
  return isDirectChild(file, yield* historyRoot) && isResultFile(baseName(file)) ? file : yield* new NotARun({ file })
})

export const checkRun = Effect.fn("checkRun")(function* (file: string) {
  return yield* runFile(file)
})

export const deleteRun = Effect.fn("deleteRun")(function* (file: string, options: { readonly trash: boolean }) {
  const run = yield* runFile(file)
  const store = yield* FileStore
  yield* options.trash ? store.trash(run) : store.remove(run)
})
