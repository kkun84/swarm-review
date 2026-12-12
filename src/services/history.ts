import { Array as Arr, Effect, Order } from "effect"
import { parseSarif } from "../core/parse-run.ts"
import { baseName, isDirectChild, joinPath } from "../core/paths.ts"
import { artifactKey, isResultFile, RESULT_EXTENSION, type ReviewRun } from "../core/review-run.ts"
import { decodeText } from "../core/text.ts"
import { FileAccessFailed, NotARun } from "./errors.ts"
import { FileStore, Settings } from "./ports.ts"

export type RunEntry =
  | { readonly status: "complete"; readonly id: string; readonly file: string; readonly run: ReviewRun }
  | { readonly status: "invalid"; readonly id: string; readonly file: string; readonly reason: string; readonly newerFormat: boolean }

const newestFirst: Order.Order<RunEntry> = Order.flip(Order.mapInput(Order.String, (entry: RunEntry) => entry.id))

const runIdOf = (file: string): string => baseName(file).slice(0, -RESULT_EXTENSION.length)

const loadEntry = Effect.fn("loadEntry")(function* (file: string) {
  const store = yield* FileStore
  const id = runIdOf(file)
  const parsed = parseSarif(decodeText(yield* store.read(file)))

  return parsed.ok
    ? ({ status: "complete", id, file, run: parsed.run } satisfies RunEntry)
    : ({ status: "invalid", id, file, reason: parsed.reason, newerFormat: parsed.newerFormat } satisfies RunEntry)
})

const historyRoot = Effect.gen(function* () {
  return (yield* (yield* Settings).read).historyFolder
})

export const listRuns = Effect.fn("listRuns")(function* () {
  const store = yield* FileStore
  const root = yield* historyRoot
  const entries = yield* store.list(root)

  const runs = yield* Effect.forEach(
    entries.filter((entry) => entry.type === "file" && isResultFile(entry.name)),
    (entry) => {
      const file = joinPath(root, entry.name)

      return loadEntry(file).pipe(
        Effect.catchTag("FileAccessFailed", (error) =>
          Effect.succeed<RunEntry>({ status: "invalid", id: runIdOf(file), file, reason: error.detail, newerFormat: false })
        )
      )
    }
  )

  return Arr.sort(runs, newestFirst)
})

const runFile = Effect.fn("runFile")(function* (file: string) {
  return isDirectChild(file, yield* historyRoot) && isResultFile(baseName(file)) ? file : yield* new NotARun({ file })
})

export const readSnapshot = Effect.fn("readSnapshot")(function* (file: string, key: string) {
  const entry = yield* loadEntry(yield* runFile(file))

  if (entry.status === "invalid") {
    return yield* new FileAccessFailed({ path: file, detail: entry.reason })
  }

  const artifact = entry.run.artifacts.find((candidate) => artifactKey(candidate) === key)

  return artifact === undefined ? yield* new FileAccessFailed({ path: file, detail: `artifactsに${key}がありません` }) : artifact.contents
})

export const checkRun = Effect.fn("checkRun")(function* (file: string) {
  return yield* runFile(file)
})

export const deleteRun = Effect.fn("deleteRun")(function* (file: string, options: { readonly trash: boolean }) {
  const run = yield* runFile(file)
  const store = yield* FileStore
  yield* options.trash ? store.trash(run) : store.remove(run)
})
