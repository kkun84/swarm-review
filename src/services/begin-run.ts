import { DateTime, Effect, Result } from "effect"
import { FINDINGS_DIR, MANIFEST_FILE, renderManifest, type Manifest } from "../core/manifest.ts"
import { isSafeRelativePath, joinPath, normalizePath } from "../core/paths.ts"
import {
  buildManifest,
  diffChanges,
  parseTargets,
  prepareSnapshots,
  targetLabels,
  type Collected,
  type PrepareError,
  type ReviewTargets,
  type Skipped,
  type Snapshot
} from "../core/plan-run.ts"
import { runId } from "../core/run-id.ts"
import { isKnownEncoding } from "../core/text.ts"
import { FileAccessFailed, InvalidTarget, UnknownEncoding, UnsupportedEncoding, type BeginError } from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"
import { readCriteria } from "./read-criteria.ts"
import { walk } from "./walk.ts"

export type { Skipped } from "../core/plan-run.ts"

export interface BeginOptions {
  readonly kind: ReviewTargets["kind"]
  readonly targets: ReadonlyArray<string>
  readonly criteriaFolder: string
  readonly historyFolder: string
  readonly encoding?: string
  readonly tool: { readonly name: string; readonly version: string }
}

export interface BeginResult {
  readonly runDirectory: string
  readonly manifest: Manifest
  readonly skipped: ReadonlyArray<Skipped>
}

const RUN_ID_ATTEMPTS = 16

const unsupported = (folder: string, paths: ReadonlyArray<string>): ReadonlyArray<Skipped> =>
  paths.map((path) => ({ path: joinPath(folder, path), reason: "unsupported" }))

const readFolder = Effect.fn("readFolder")(function* (folder: string, exclude: ReadonlyArray<string>) {
  const store = yield* FileStore

  if (!(yield* store.exists(folder))) {
    return yield* new InvalidTarget({ detail: `${folder}がありません` })
  }

  const walked = yield* walk(folder, exclude)

  const files = yield* Effect.forEach(walked.files, (path) =>
    store.read(joinPath(folder, path)).pipe(Effect.map((bytes) => [path, bytes] as const))
  )

  return { files: new Map(files), skipped: unsupported(folder, walked.unsupported) }
})

const fileSnapshots = Effect.fn("fileSnapshots")(function* (files: ReadonlyArray<string>) {
  const store = yield* FileStore

  return yield* Effect.forEach(files, (path) =>
    Effect.gen(function* () {
      if (!(yield* store.exists(path))) {
        return yield* new InvalidTarget({ detail: `${path}がありません` })
      }

      const bytes = yield* store.read(path)

      return { path, original: path, snapshot: joinPath("snapshot", path), bytes } satisfies Snapshot
    })
  )
})

const collect = Effect.fn("collect")(function* (targets: ReviewTargets, exclude: ReadonlyArray<string>) {
  if (targets.kind === "file") {
    return { kind: targets.kind, snapshots: yield* fileSnapshots(targets.files), skipped: [] } satisfies Collected
  }

  if (targets.kind === "folder") {
    const read = yield* readFolder(targets.folder, exclude)

    const snapshots = [...read.files].map(([path, bytes]): Snapshot => {
      const original = joinPath(targets.folder, path)

      return { path: original, original, snapshot: joinPath("snapshot", original), bytes }
    })

    return { kind: targets.kind, snapshots, skipped: read.skipped } satisfies Collected
  }

  const old = yield* readFolder(targets.before, exclude)
  const current = yield* readFolder(targets.after, exclude)
  const { changes, skipped } = diffChanges(targets, old.files, current.files)

  return {
    kind: targets.kind,
    before: targets.before,
    after: targets.after,
    changes,
    skipped: [...old.skipped, ...current.skipped, ...skipped]
  } satisfies Collected
})

const prepareError = (error: PrepareError): InvalidTarget | UnknownEncoding =>
  error.kind === "NoText"
    ? new InvalidTarget({ detail: "レビューできるテキストファイルがありません" })
    : new UnknownEncoding({ paths: error.paths, ...(error.encoding === undefined ? {} : { encoding: error.encoding }) })

const newRunDirectory = Effect.fn("newRunDirectory")(function* (historyFolder: string, now: Date) {
  const store = yield* FileStore
  const entropy = yield* Entropy

  for (let attempt = 0; attempt < RUN_ID_ATTEMPTS; attempt++) {
    const [high = 0, low = 0] = yield* entropy.bytes(2)
    const id = runId(now, high * 256 + low)
    const directory = joinPath(historyFolder, id)

    if (!(yield* store.exists(directory))) {
      return { id, directory }
    }
  }

  return yield* new FileAccessFailed({ path: historyFolder, detail: "新しい実行ディレクトリの名前を決められませんでした" })
})

const checkedFolder = (path: string, option: string): Effect.Effect<string, InvalidTarget> => {
  const normalized = normalizePath(path)

  return isSafeRelativePath(normalized)
    ? Effect.succeed(normalized)
    : Effect.fail(new InvalidTarget({ detail: `${option}には、ワークスペースの中のフォルダを相対パスで指定してください(${path})` }))
}

export const beginRun = Effect.fn("beginRun")(function* (options: BeginOptions) {
  const store = yield* FileStore

  if (options.encoding !== undefined && !isKnownEncoding(options.encoding)) {
    return yield* new UnsupportedEncoding({ encoding: options.encoding })
  }

  const historyFolder = yield* checkedFolder(options.historyFolder, "--history")
  const criteriaFolder = yield* checkedFolder(options.criteriaFolder, "--criteria")
  const criteria = yield* readCriteria(criteriaFolder, [historyFolder])

  const targets = yield* Effect.fromResult(
    Result.mapError(parseTargets(options.kind, options.targets), (detail) => new InvalidTarget({ detail }))
  )

  const collected = yield* collect(targets, [historyFolder, criteriaFolder])
  const prepared = yield* Effect.fromResult(Result.mapError(prepareSnapshots(collected, options.encoding), prepareError))

  const now = yield* DateTime.now
  const { id, directory: runDirectory } = yield* newRunDirectory(historyFolder, DateTime.toDateUtc(now))

  const manifest = buildManifest(prepared, {
    runId: id,
    startTime: DateTime.formatIso(now),
    targets: targetLabels(targets),
    tool: options.tool,
    criteria: criteria.map(({ criterion }) => criterion)
  })

  yield* Effect.forEach(criteria, ({ bytes, criterion }) => store.write(joinPath(runDirectory, criterion.snapshot), bytes), {
    discard: true
  })
  yield* Effect.forEach(prepared.snapshots, (snapshot) => store.write(joinPath(runDirectory, snapshot.snapshot), snapshot.bytes), {
    discard: true
  })
  yield* store.makeDirectory(joinPath(runDirectory, FINDINGS_DIR))
  yield* store.write(joinPath(runDirectory, MANIFEST_FILE), new TextEncoder().encode(renderManifest(manifest)))

  return { runDirectory, manifest, skipped: prepared.skipped } satisfies BeginResult
}) satisfies (options: BeginOptions) => Effect.Effect<BeginResult, BeginError, FileStore | Entropy>
