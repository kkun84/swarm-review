import { Clock, Effect } from "effect"
import { conflictingCriteria, criterionId, criterionName, findingsFileName, isCriteriaFile } from "../core/criteria.ts"
import { FINDINGS_DIR, MANIFEST_FILE, renderManifest, type Manifest, type ManifestCriterion, type ManifestFile } from "../core/manifest.ts"
import { isSafeRelativePath, isWorkspacePath, joinPath, normalizePath } from "../core/paths.ts"
import type { DiffSide, DiffStatus, ReviewKind } from "../core/review-run.ts"
import { runId } from "../core/run-id.ts"
import { canDecode, decodeText, isBinary, isKnownEncoding, isUtf8, sameBytes } from "../core/text.ts"
import {
  FileAccessFailed,
  InvalidCriteria,
  InvalidTarget,
  NoCriteria,
  UnknownEncoding,
  UnsupportedEncoding,
  type BeginError
} from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"
import { walk } from "./walk.ts"

export interface BeginOptions {
  readonly kind: ReviewKind
  readonly targets: ReadonlyArray<string>
  readonly criteriaFolder: string
  readonly historyFolder: string
  readonly encoding?: string
  readonly tool: { readonly name: string; readonly version: string }
}

export type SkipReason = "binary" | "unsupported"

export interface Skipped {
  readonly path: string
  readonly reason: SkipReason
}

export interface BeginResult {
  readonly runDirectory: string
  readonly manifest: Manifest
  readonly skipped: ReadonlyArray<Skipped>
}

interface Source {
  readonly path: string
  readonly original: string
  readonly snapshot: string
  readonly bytes: Uint8Array
  readonly side?: DiffSide
}

interface Collected {
  readonly sources: ReadonlyArray<Source>
  readonly skipped: ReadonlyArray<Skipped>
  readonly diff?: Manifest["diff"]
}

const RUN_ID_ATTEMPTS = 16

const unsupported = (folder: string, paths: ReadonlyArray<string>): ReadonlyArray<Skipped> =>
  paths.map((path) => ({ path: joinPath(folder, path), reason: "unsupported" }))

const readCriteria = Effect.fn("readCriteria")(function* (folder: string, exclude: ReadonlyArray<string>) {
  const store = yield* FileStore
  const paths = (yield* walk(folder, exclude)).files.filter((path) => isCriteriaFile(path))
  if (paths.length === 0) {
    return yield* new NoCriteria({ folder })
  }
  const conflicts = conflictingCriteria(paths.map((path) => criterionId(path)))
  if (conflicts.length > 0) {
    return yield* new InvalidCriteria({ reason: "conflict", paths: conflicts.map((id) => joinPath(folder, id)) })
  }
  const criteria = yield* Effect.forEach(paths, (path) => store.read(joinPath(folder, path)).pipe(Effect.map((bytes) => ({ path, bytes }))))
  const notUtf8 = criteria.filter(({ bytes }) => !isUtf8(bytes)).map(({ path }) => joinPath(folder, path))
  if (notUtf8.length > 0) {
    return yield* new InvalidCriteria({ reason: "notUtf8", paths: notUtf8 })
  }
  return criteria.map(({ path, bytes }) => {
    const id = criterionId(path)
    return {
      bytes,
      criterion: {
        id,
        name: criterionName(decodeText(bytes, "utf-8"), id),
        snapshot: joinPath("criteria", path),
        findings: joinPath(FINDINGS_DIR, findingsFileName(id))
      } satisfies ManifestCriterion
    }
  })
})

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

const fileSources = Effect.fn("fileSources")(function* (targets: ReadonlyArray<string>) {
  const store = yield* FileStore
  if (targets.length === 0) {
    return yield* new InvalidTarget({ detail: "レビューするファイルを1つ以上指定してください" })
  }
  const sources = yield* Effect.forEach([...new Set(targets)], (path) =>
    Effect.gen(function* () {
      if (!isSafeRelativePath(path)) {
        return yield* new InvalidTarget({ detail: `ワークスペースの中のファイルを相対パスで指定してください(${path})` })
      }
      if (!(yield* store.exists(path))) {
        return yield* new InvalidTarget({ detail: `${path}がありません` })
      }
      const bytes = yield* store.read(path)
      return { path, original: path, snapshot: joinPath("snapshot", path), bytes } satisfies Source
    })
  )
  return { sources, skipped: [] } satisfies Collected
})

const folderSources = Effect.fn("folderSources")(function* (targets: ReadonlyArray<string>, exclude: ReadonlyArray<string>) {
  const [folder, ...rest] = targets
  if (folder === undefined || rest.length > 0) {
    return yield* new InvalidTarget({ detail: "フォルダのレビューでは、フォルダを1つだけ指定してください" })
  }
  if (!isWorkspacePath(folder)) {
    return yield* new InvalidTarget({ detail: `ワークスペースの中のフォルダを相対パスで指定してください(${folder})` })
  }
  const read = yield* readFolder(folder, exclude)
  const sources = [...read.files].map(([path, bytes]): Source => {
    const original = joinPath(folder, path)
    return { path: original, original, snapshot: joinPath("snapshot", original), bytes }
  })
  return { sources, skipped: read.skipped } satisfies Collected
})

interface DiffEntry {
  readonly pair?: { readonly path: string; readonly status: DiffStatus }
  readonly sources: ReadonlyArray<Source>
  readonly skipped: ReadonlyArray<Skipped>
}

const diffEntry = (
  folders: { readonly before: string; readonly after: string },
  path: string,
  old: Uint8Array | undefined,
  current: Uint8Array | undefined
): DiffEntry => {
  if (old !== undefined && current !== undefined && sameBytes(old, current)) {
    return { sources: [], skipped: [] }
  }
  const sides = [
    { side: "before" as const, bytes: old },
    { side: "after" as const, bytes: current }
  ].flatMap(({ side, bytes }) => (bytes === undefined ? [] : [{ side, bytes, original: joinPath(folders[side], path) }]))
  const binary = sides.filter(({ bytes }) => isBinary(bytes))
  if (binary.length > 0) {
    return { sources: [], skipped: binary.map(({ original }): Skipped => ({ path: original, reason: "binary" })) }
  }
  const status: DiffStatus = old === undefined ? "added" : current === undefined ? "deleted" : "modified"
  return {
    pair: { path, status },
    sources: sides.map(({ side, bytes, original }) => ({ path, original, snapshot: joinPath("snapshot", side, path), bytes, side })),
    skipped: []
  }
}

const diffFolders = (targets: ReadonlyArray<string>): Effect.Effect<{ readonly before: string; readonly after: string }, InvalidTarget> => {
  const [before, after, ...rest] = targets
  if (before === undefined || after === undefined || rest.length > 0) {
    return Effect.fail(new InvalidTarget({ detail: "差分のレビューでは、変更前と変更後のフォルダを順に指定してください" }))
  }
  const outside = [before, after].find((folder) => !isSafeRelativePath(folder))
  if (outside !== undefined) {
    return Effect.fail(new InvalidTarget({ detail: `ワークスペースの中のフォルダを相対パスで指定してください(${outside})` }))
  }
  return before === after
    ? Effect.fail(new InvalidTarget({ detail: "変更前と変更後に同じフォルダが指定されています" }))
    : Effect.succeed({ before, after })
}

const diffSources = Effect.fn("diffSources")(function* (targets: ReadonlyArray<string>, exclude: ReadonlyArray<string>) {
  const folders = yield* diffFolders(targets)
  const old = yield* readFolder(folders.before, exclude)
  const current = yield* readFolder(folders.after, exclude)
  const entries = [...new Set([...old.files.keys(), ...current.files.keys()])]
    .toSorted()
    .map((path) => diffEntry(folders, path, old.files.get(path), current.files.get(path)))
  return {
    sources: entries.flatMap((entry) => entry.sources),
    skipped: [...old.skipped, ...current.skipped, ...entries.flatMap((entry) => entry.skipped)],
    diff: { ...folders, pairs: entries.flatMap((entry) => (entry.pair === undefined ? [] : [entry.pair])) }
  } satisfies Collected
})

const encodingsOf = (
  sources: ReadonlyArray<Source>,
  encoding: string | undefined
): Effect.Effect<ReadonlyArray<string>, UnknownEncoding> => {
  const utf8 = sources.map((source) => isUtf8(source.bytes))
  const others = sources.filter((_, at) => utf8[at] !== true)
  if (others.length > 0 && encoding === undefined) {
    return Effect.fail(new UnknownEncoding({ paths: others.map((source) => source.original) }))
  }
  const undecodable = others.filter((source) => encoding !== undefined && !canDecode(source.bytes, encoding))
  if (undecodable.length > 0) {
    return Effect.fail(
      new UnknownEncoding({ paths: undecodable.map((source) => source.original), ...(encoding === undefined ? {} : { encoding }) })
    )
  }
  return Effect.succeed(sources.map((_, at) => (utf8[at] === true ? "utf-8" : (encoding ?? "utf-8"))))
}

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
  const targets = options.targets.map((target) => normalizePath(target))
  const exclude = [historyFolder, criteriaFolder]
  const criteria = yield* readCriteria(criteriaFolder, [historyFolder])

  const collected: Collected =
    options.kind === "diff"
      ? yield* diffSources(targets, exclude)
      : options.kind === "file"
        ? yield* fileSources(targets)
        : yield* folderSources(targets, exclude)
  const binary = collected.sources.filter((source) => isBinary(source.bytes))
  const sources = collected.sources.filter((source) => !isBinary(source.bytes))
  if (sources.length === 0) {
    return yield* new InvalidTarget({ detail: "レビューできるテキストファイルがありません" })
  }
  const encodings = yield* encodingsOf(sources, options.encoding)

  const now = new Date(yield* Clock.currentTimeMillis)
  const { id, directory: runDirectory } = yield* newRunDirectory(historyFolder, now)

  const files: ReadonlyArray<ManifestFile> = sources.map((source, at) => ({
    path: source.path,
    snapshot: source.snapshot,
    encoding: encodings[at] ?? "utf-8",
    ...(source.side === undefined ? {} : { side: source.side })
  }))
  const manifest: Manifest = {
    runId: id,
    kind: options.kind,
    startTime: now.toISOString(),
    targets: [...new Set(targets)].map((target) => (target === "" ? "." : target)),
    tool: options.tool,
    criteria: criteria.map(({ criterion }) => criterion),
    files,
    ...(collected.diff === undefined ? {} : { diff: collected.diff })
  }

  yield* Effect.forEach(criteria, ({ bytes, criterion }) => store.write(joinPath(runDirectory, criterion.snapshot), bytes), {
    discard: true
  })
  yield* Effect.forEach(sources, (source) => store.write(joinPath(runDirectory, source.snapshot), source.bytes), { discard: true })
  yield* store.makeDirectory(joinPath(runDirectory, FINDINGS_DIR))
  yield* store.write(joinPath(runDirectory, MANIFEST_FILE), new TextEncoder().encode(renderManifest(manifest)))
  const skipped = [...collected.skipped, ...binary.map((source): Skipped => ({ path: source.original, reason: "binary" }))]
  return {
    runDirectory,
    manifest,
    skipped: skipped.toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  } satisfies BeginResult
}) satisfies (options: BeginOptions) => Effect.Effect<BeginResult, BeginError, FileStore | Entropy>
