import { Effect } from "effect"
import { parseSarif } from "../core/parse-run.ts"
import { isSafeRelativePath, joinPath, normalizePath } from "../core/paths.ts"
import { RESULTS_FILE, type ReviewRun } from "../core/review-run.ts"
import { decodeText } from "../core/text.ts"
import { FileAccessFailed } from "./errors.ts"
import { FileStore, Settings } from "./ports.ts"

/** 履歴の中の実行1回分。`directory`はワークスペースからの相対パス。 */
export type RunEntry =
  | { readonly status: "complete"; readonly id: string; readonly directory: string; readonly run: ReviewRun }
  | { readonly status: "incomplete"; readonly id: string; readonly directory: string }
  | { readonly status: "invalid"; readonly id: string; readonly directory: string; readonly reason: string }

const loadEntry = Effect.fn("loadEntry")(function* (directory: string, id: string) {
  const store = yield* FileStore
  const results = joinPath(directory, RESULTS_FILE)
  if (!(yield* store.exists(results))) {
    return { status: "incomplete", id, directory } satisfies RunEntry
  }
  const parsed = parseSarif(decodeText(yield* store.read(results), "utf-8"))
  return parsed.ok
    ? ({ status: "complete", id, directory, run: parsed.run } satisfies RunEntry)
    : ({ status: "invalid", id, directory, reason: parsed.reason } satisfies RunEntry)
})

/**
 * 履歴ルートの実行を、新しい順に読む。1つの実行が読めなくても、他の実行は読む。
 */
export const listRuns = Effect.fn("listRuns")(function* () {
  const store = yield* FileStore
  const root = normalizePath((yield* (yield* Settings).read).historyFolder)
  const entries = yield* store.list(root)
  const runs = yield* Effect.forEach(
    entries.filter((entry) => entry.directory),
    (entry) => {
      const directory = joinPath(root, entry.name)
      return loadEntry(directory, entry.name).pipe(
        Effect.catchTag("FileAccessFailed", (error) =>
          Effect.succeed<RunEntry>({ status: "invalid", id: entry.name, directory, reason: error.detail })
        )
      )
    }
  )
  return runs.toSorted((left, right) => right.id.localeCompare(left.id))
})

/** スナップショットを文字列で読む。`uri`は実行ディレクトリからの相対パス。 */
export const readSnapshot = Effect.fn("readSnapshot")(function* (directory: string, uri: string, encoding: string) {
  if (!isSafeRelativePath(uri)) {
    return yield* new FileAccessFailed({ path: uri, detail: "実行ディレクトリの外を指しています" })
  }
  const bytes = yield* (yield* FileStore).read(joinPath(directory, uri))
  return decodeText(bytes, encoding)
})

/** 実行を消す。 */
export const deleteRun = Effect.fn("deleteRun")(function* (directory: string) {
  yield* (yield* FileStore).remove(directory)
})
