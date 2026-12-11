import { Clock, Effect } from "effect"
import { criterionId, criterionName, findingsFileName, isCriteriaFile } from "../core/criteria.ts"
import { FINDINGS_DIR, MANIFEST_FILE, renderManifest, type Manifest, type ManifestCriterion, type ManifestFile } from "../core/manifest.ts"
import { joinPath, normalizePath } from "../core/paths.ts"
import type { DiffSide, DiffStatus, ReviewKind } from "../core/review-run.ts"
import { runId } from "../core/run-id.ts"
import { decodeText, isBinary, isKnownEncoding, isUtf8, sameBytes } from "../core/text.ts"
import { InvalidTarget, NoCriteria, UnknownEncoding, type BeginError } from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"
import { walk } from "./walk.ts"

export interface BeginOptions {
  readonly kind: ReviewKind
  /** fileは1つ以上のファイル、folderは1つのフォルダ、diffは変更前と変更後のフォルダ。 */
  readonly targets: ReadonlyArray<string>
  readonly criteriaFolder: string
  readonly historyFolder: string
  /** UTF-8として読めないテキストファイルの文字コード。 */
  readonly encoding?: string
  readonly tool: { readonly name: string; readonly version: string }
}

export interface BeginResult {
  readonly runDirectory: string
  readonly manifest: Manifest
  /** バイナリなので対象から外したファイル。 */
  readonly skipped: ReadonlyArray<string>
}

/** 読み込んだ対象ファイル。 */
interface Source {
  readonly path: string
  readonly snapshot: string
  readonly bytes: Uint8Array
  readonly side?: DiffSide
}

const readCriteria = Effect.fn("readCriteria")(function* (folder: string, exclude: ReadonlyArray<string>) {
  const store = yield* FileStore
  const paths = (yield* walk(folder, exclude)).filter((path) => isCriteriaFile(path))
  if (paths.length === 0) {
    return yield* new NoCriteria({ folder })
  }
  return yield* Effect.forEach(paths, (path) =>
    Effect.gen(function* () {
      const bytes = yield* store.read(joinPath(folder, path))
      const id = criterionId(path)
      return {
        bytes,
        criterion: {
          id,
          name: criterionName(decodeText(bytes, "utf-8"), id),
          snapshot: joinPath("criteria", path),
          findings: joinPath(FINDINGS_DIR, findingsFileName(id))
        }
      }
    })
  )
})

const readFiles = Effect.fn("readFiles")(function* (folder: string, paths: ReadonlyArray<string>) {
  const store = yield* FileStore
  return yield* Effect.forEach(paths, (path) => store.read(joinPath(folder, path)).pipe(Effect.map((bytes) => ({ path, bytes }))))
})

const fileSources = Effect.fn("fileSources")(function* (targets: ReadonlyArray<string>) {
  const store = yield* FileStore
  if (targets.length === 0) {
    return yield* new InvalidTarget({ detail: "レビューするファイルを1つ以上指定してください" })
  }
  return yield* Effect.forEach(targets, (path) =>
    store.read(path).pipe(Effect.map((bytes): Source => ({ path, snapshot: joinPath("snapshot", path), bytes })))
  )
})

const folderSources = Effect.fn("folderSources")(function* (targets: ReadonlyArray<string>, exclude: ReadonlyArray<string>) {
  const [folder, ...rest] = targets
  if (folder === undefined || rest.length > 0) {
    return yield* new InvalidTarget({ detail: "フォルダのレビューでは、フォルダを1つだけ指定してください" })
  }
  const files = yield* readFiles(folder, yield* walk(folder, exclude))
  return files.map(({ path, bytes }): Source => {
    const original = joinPath(folder, path)
    return { path: original, snapshot: joinPath("snapshot", original), bytes }
  })
})

const diffSources = Effect.fn("diffSources")(function* (targets: ReadonlyArray<string>, exclude: ReadonlyArray<string>) {
  const [before, after, ...rest] = targets
  if (before === undefined || after === undefined || rest.length > 0) {
    return yield* new InvalidTarget({ detail: "差分のレビューでは、変更前と変更後のフォルダを順に指定してください" })
  }
  const beforeFiles = new Map((yield* readFiles(before, yield* walk(before, exclude))).map(({ path, bytes }) => [path, bytes]))
  const afterFiles = new Map((yield* readFiles(after, yield* walk(after, exclude))).map(({ path, bytes }) => [path, bytes]))
  const sources: Array<Source> = []
  const pairs: Array<{ readonly path: string; readonly status: DiffStatus }> = []
  for (const path of [...new Set([...beforeFiles.keys(), ...afterFiles.keys()])].toSorted()) {
    const old = beforeFiles.get(path)
    const current = afterFiles.get(path)
    if (old !== undefined && current !== undefined && sameBytes(old, current)) {
      continue
    }
    pairs.push({ path, status: old === undefined ? "added" : current === undefined ? "deleted" : "modified" })
    if (old !== undefined) sources.push({ path, snapshot: joinPath("snapshot/before", path), bytes: old, side: "before" })
    if (current !== undefined) sources.push({ path, snapshot: joinPath("snapshot/after", path), bytes: current, side: "after" })
  }
  return { sources, diff: { before, after, pairs } }
})

/** 文字コードを決める。UTF-8として読めないファイルは`encoding`の指定が要る。 */
const encodingsOf = (
  sources: ReadonlyArray<Source>,
  encoding: string | undefined
): Effect.Effect<ReadonlyArray<string>, UnknownEncoding> => {
  const unknown = sources.filter((source) => !isUtf8(source.bytes))
  if (unknown.length > 0 && (encoding === undefined || !isKnownEncoding(encoding))) {
    return Effect.fail(new UnknownEncoding({ paths: unknown.map((source) => source.snapshot) }))
  }
  return Effect.succeed(sources.map((source) => (isUtf8(source.bytes) ? "utf-8" : (encoding ?? "utf-8"))))
}

/**
 * レビューを始める。実行ディレクトリを作り、対象ファイルと観点ファイルを写し、
 * サブエージェントへの割り振りを書いた作業状態を置く。
 */
export const beginRun = Effect.fn("beginRun")(function* (options: BeginOptions) {
  const store = yield* FileStore
  const targets = options.targets.map(normalizePath)
  const exclude = [normalizePath(options.historyFolder), normalizePath(options.criteriaFolder)]
  const criteria = yield* readCriteria(normalizePath(options.criteriaFolder), [normalizePath(options.historyFolder)])

  const collected =
    options.kind === "diff"
      ? yield* diffSources(targets, exclude)
      : { sources: options.kind === "file" ? yield* fileSources(targets) : yield* folderSources(targets, exclude), diff: undefined }
  const skipped = collected.sources.filter((source) => isBinary(source.bytes))
  const sources = collected.sources.filter((source) => !isBinary(source.bytes))
  if (sources.length === 0) {
    return yield* new InvalidTarget({ detail: "レビューできるテキストファイルがありません" })
  }
  const encodings = yield* encodingsOf(sources, options.encoding)

  const now = new Date(yield* Clock.currentTimeMillis)
  const [high = 0, low = 0] = yield* (yield* Entropy).bytes(2)
  const id = runId(now, high * 256 + low)
  const runDirectory = joinPath(normalizePath(options.historyFolder), id)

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
    targets,
    tool: options.tool,
    criteria: criteria.map(({ criterion }): ManifestCriterion => criterion),
    files,
    ...(collected.diff === undefined ? {} : { diff: collected.diff })
  }

  yield* Effect.forEach(criteria, ({ bytes, criterion }) => store.write(joinPath(runDirectory, criterion.snapshot), bytes), {
    discard: true
  })
  yield* Effect.forEach(sources, (source) => store.write(joinPath(runDirectory, source.snapshot), source.bytes), { discard: true })
  yield* store.write(joinPath(runDirectory, MANIFEST_FILE), new TextEncoder().encode(renderManifest(manifest)))
  return { runDirectory, manifest, skipped: skipped.map((source) => source.snapshot) } satisfies BeginResult
}) satisfies (options: BeginOptions) => Effect.Effect<BeginResult, BeginError, FileStore | Entropy>
