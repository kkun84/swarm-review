import { DateTime, Effect } from "effect"
import { FINDINGS_DIR, MANIFEST_FILE, renderManifest, type Manifest } from "../core/manifest.ts"
import { resultFile } from "../core/review-run.ts"
import { isSafeRelativePath, isWithin, isWorkspacePath, joinPath, normalizePath } from "../core/paths.ts"
import { runId } from "../core/run-id.ts"
import { FileAccessFailed, InvalidTarget, type BeginError } from "./errors.ts"
import { Entropy, FileStore, TempFolder } from "./ports.ts"
import { readCriteria } from "./read-criteria.ts"

export type BeginSubject = { readonly kind: "paths"; readonly targets: ReadonlyArray<string> } | { readonly kind: "diff" }

export interface BeginOptions {
  readonly subject: BeginSubject
  readonly criteriaFolder: string
  readonly historyFolder: string
  readonly tool: { readonly name: string; readonly version: string }
}

export interface BeginResult {
  readonly workDirectory: string
  readonly manifest: Manifest
}

const RUN_ID_ATTEMPTS = 16

const checkedTargets = Effect.fn("checkedTargets")(function* (targets: ReadonlyArray<string>) {
  const store = yield* FileStore

  if (targets.length === 0) {
    return yield* new InvalidTarget({ detail: "レビューするファイルかフォルダを1つ以上指定してください" })
  }

  const normalized = [...new Set(targets.map((target) => normalizePath(target)))]
  const outside = normalized.filter((path) => !isWorkspacePath(path))

  if (outside.length > 0) {
    return yield* new InvalidTarget({ detail: `ワークスペースの中を相対パスで指定してください: ${outside.join(", ")}` })
  }

  const missing = yield* Effect.filter(normalized, (path) => Effect.map(store.exists(path), (exists) => !exists))

  if (missing.length > 0) {
    return yield* new InvalidTarget({ detail: `見つかりません: ${missing.join(", ")}` })
  }

  return normalized.filter((path) => !normalized.some((other) => other !== path && isWithin(path, other)))
})

const newRunId = Effect.fn("newRunId")(function* (historyFolder: string, now: Date) {
  const store = yield* FileStore
  const entropy = yield* Entropy

  for (let attempt = 0; attempt < RUN_ID_ATTEMPTS; attempt++) {
    const [high = 0, low = 0] = yield* entropy.bytes(2)
    const id = runId(now, high * 256 + low)

    if (!(yield* store.exists(resultFile(historyFolder, id)))) {
      return id
    }
  }

  return yield* new FileAccessFailed({ path: historyFolder, detail: "新しい実行IDを決められませんでした" })
})

const checkedFolder = (path: string, option: string): Effect.Effect<string, InvalidTarget> => {
  const normalized = normalizePath(path)

  return isSafeRelativePath(normalized)
    ? Effect.succeed(normalized)
    : Effect.fail(new InvalidTarget({ detail: `${option}には、ワークスペースの中のフォルダを相対パスで指定してください(${path})` }))
}

export const beginRun = Effect.fn("beginRun")(function* (options: BeginOptions) {
  const store = yield* FileStore
  const historyFolder = yield* checkedFolder(options.historyFolder, "--history")
  const criteriaFolder = yield* checkedFolder(options.criteriaFolder, "--criteria")
  const criteria = yield* readCriteria(criteriaFolder)

  const subject =
    options.subject.kind === "paths" ? { kind: "paths" as const, targets: yield* checkedTargets(options.subject.targets) } : options.subject

  const now = yield* DateTime.now
  const id = yield* newRunId(historyFolder, DateTime.toDateUtc(now))
  const workDirectory = yield* (yield* TempFolder).make

  const manifest: Manifest = {
    runId: id,
    startTime: DateTime.formatIso(now),
    historyFolder,
    tool: options.tool,
    criteria: criteria.map(({ criterion }) => criterion),
    ...subject
  }

  yield* Effect.forEach(criteria, ({ bytes, criterion }) => store.write(joinPath(workDirectory, criterion.snapshot), bytes), {
    discard: true
  })
  yield* store.makeDirectory(joinPath(workDirectory, FINDINGS_DIR))
  yield* store.write(joinPath(workDirectory, MANIFEST_FILE), new TextEncoder().encode(renderManifest(manifest)))

  return { workDirectory, manifest } satisfies BeginResult
}) satisfies (options: BeginOptions) => Effect.Effect<BeginResult, BeginError, FileStore | Entropy | TempFolder>
