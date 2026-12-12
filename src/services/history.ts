import { Array as Arr, Effect, Order } from "effect"
import { parseSarif } from "../core/parse-run.ts"
import { baseName, isDirectChild, joinPath } from "../core/paths.ts"
import { artifactKey, RESULTS_FILE, type ReviewRun } from "../core/review-run.ts"
import { decodeText } from "../core/text.ts"
import { FileAccessFailed, NotARun } from "./errors.ts"
import { FileStore, Settings } from "./ports.ts"

export type RunEntry =
  | { readonly status: "complete"; readonly id: string; readonly directory: string; readonly run: ReviewRun }
  | { readonly status: "incomplete"; readonly id: string; readonly directory: string }
  | { readonly status: "invalid"; readonly id: string; readonly directory: string; readonly reason: string; readonly newerFormat: boolean }

const newestFirst: Order.Order<RunEntry> = Order.flip(Order.mapInput(Order.String, (entry: RunEntry) => entry.id))

const loadEntry = Effect.fn("loadEntry")(function* (directory: string, id: string) {
  const store = yield* FileStore
  const results = joinPath(directory, RESULTS_FILE)

  if (!(yield* store.exists(results))) {
    return { status: "incomplete", id, directory } satisfies RunEntry
  }

  const parsed = parseSarif(decodeText(yield* store.read(results)))

  return parsed.ok
    ? ({ status: "complete", id, directory, run: parsed.run } satisfies RunEntry)
    : ({ status: "invalid", id, directory, reason: parsed.reason, newerFormat: parsed.newerFormat } satisfies RunEntry)
})

const historyRoot = Effect.gen(function* () {
  return (yield* (yield* Settings).read).historyFolder
})

export const listRuns = Effect.fn("listRuns")(function* () {
  const store = yield* FileStore
  const root = yield* historyRoot
  const entries = yield* store.list(root)

  const runs = yield* Effect.forEach(
    entries.filter((entry) => entry.type === "directory"),
    (entry) => {
      const directory = joinPath(root, entry.name)

      return loadEntry(directory, entry.name).pipe(
        Effect.catchTag("FileAccessFailed", (error) =>
          Effect.succeed<RunEntry>({ status: "invalid", id: entry.name, directory, reason: error.detail, newerFormat: false })
        )
      )
    }
  )

  return Arr.sort(runs, newestFirst)
})

const runDirectory = Effect.fn("runDirectory")(function* (directory: string) {
  return isDirectChild(directory, yield* historyRoot) ? directory : yield* new NotARun({ directory })
})

export const readSnapshot = Effect.fn("readSnapshot")(function* (directory: string, key: string) {
  const run = yield* runDirectory(directory)
  const entry = yield* loadEntry(run, baseName(run))
  const results = joinPath(run, RESULTS_FILE)

  if (entry.status === "incomplete") {
    return yield* new FileAccessFailed({ path: results, detail: "results.sarifがありません" })
  }

  if (entry.status === "invalid") {
    return yield* new FileAccessFailed({ path: results, detail: entry.reason })
  }

  const artifact = entry.run.artifacts.find((candidate) => artifactKey(candidate) === key)

  return artifact === undefined
    ? yield* new FileAccessFailed({ path: results, detail: `artifactsに${key}がありません` })
    : artifact.contents
})

export const checkRun = Effect.fn("checkRun")(function* (directory: string) {
  return yield* runDirectory(directory)
})

export const deleteRun = Effect.fn("deleteRun")(function* (directory: string, options: { readonly trash: boolean }) {
  const run = yield* runDirectory(directory)
  const store = yield* FileStore
  yield* options.trash ? store.trash(run) : store.remove(run)
})
