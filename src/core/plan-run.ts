import { Array as Arr, Order, Result } from "effect"
import { type DiffManifestFile, type Manifest, type ManifestCriterion, type ManifestFile } from "./manifest.ts"
import { isSafeRelativePath, isWorkspacePath, joinPath, normalizePath } from "./paths.ts"
import type { DiffPair, DiffSide, ReviewKind } from "./review-run.ts"
import { canDecode, isBinary, isUtf8, sameBytes } from "./text.ts"

export type ReviewTargets =
  | { readonly kind: "file"; readonly files: ReadonlyArray<string> }
  | { readonly kind: "folder"; readonly folder: string }
  | { readonly kind: "diff"; readonly before: string; readonly after: string }

const outside = (what: string, path: string): string => `ワークスペースの中の${what}を相対パスで指定してください(${path})`

export const parseTargets = (kind: ReviewKind, targets: ReadonlyArray<string>): Result.Result<ReviewTargets, string> => {
  const normalized = targets.map((target) => normalizePath(target))

  if (kind === "file") {
    const files = [...new Set(normalized)]
    const unsafe = files.find((path) => !isSafeRelativePath(path))

    if (files.length === 0) return Result.fail("レビューするファイルを1つ以上指定してください")

    return unsafe === undefined ? Result.succeed({ kind, files }) : Result.fail(outside("ファイル", unsafe))
  }

  if (kind === "folder") {
    const [folder, ...rest] = normalized

    if (folder === undefined || rest.length > 0) return Result.fail("フォルダのレビューでは、フォルダを1つだけ指定してください")

    return isWorkspacePath(folder) ? Result.succeed({ kind, folder }) : Result.fail(outside("フォルダ", folder))
  }

  const [before, after, ...rest] = normalized

  if (before === undefined || after === undefined || rest.length > 0) {
    return Result.fail("差分のレビューでは、変更前と変更後のフォルダを順に指定してください")
  }

  const unsafe = [before, after].find((folder) => !isSafeRelativePath(folder))

  if (unsafe !== undefined) return Result.fail(outside("フォルダ", unsafe))

  return before === after ? Result.fail("変更前と変更後に同じフォルダが指定されています") : Result.succeed({ kind, before, after })
}

export const targetLabels = (targets: ReviewTargets): ReadonlyArray<string> => {
  if (targets.kind === "file") return targets.files

  if (targets.kind === "folder") return [targets.folder === "" ? "." : targets.folder]

  return [targets.before, targets.after]
}

export interface Snapshot {
  readonly path: string
  readonly original: string
  readonly snapshot: string
  readonly bytes: Uint8Array
}

export type Change =
  | { readonly path: string; readonly status: "added"; readonly after: Snapshot }
  | { readonly path: string; readonly status: "deleted"; readonly before: Snapshot }
  | { readonly path: string; readonly status: "modified"; readonly before: Snapshot; readonly after: Snapshot }

export interface Skipped {
  readonly path: string
  readonly reason: "binary" | "unsupported"
}

export type Collected =
  | { readonly kind: "file" | "folder"; readonly snapshots: ReadonlyArray<Snapshot>; readonly skipped: ReadonlyArray<Skipped> }
  | {
      readonly kind: "diff"
      readonly before: string
      readonly after: string
      readonly changes: ReadonlyArray<Change>
      readonly skipped: ReadonlyArray<Skipped>
    }

const sideSnapshot = (folder: string, side: DiffSide, path: string, bytes: Uint8Array): Snapshot => ({
  path,
  original: joinPath(folder, path),
  snapshot: joinPath("snapshot", side, path),
  bytes
})

const changeOf = (
  folders: { readonly before: string; readonly after: string },
  path: string,
  old: Uint8Array | undefined,
  current: Uint8Array | undefined
): Change | undefined => {
  if (old === undefined) {
    return current === undefined ? undefined : { path, status: "added", after: sideSnapshot(folders.after, "after", path, current) }
  }

  const before = sideSnapshot(folders.before, "before", path, old)

  if (current === undefined) return { path, status: "deleted", before }

  return sameBytes(old, current)
    ? undefined
    : { path, status: "modified", before, after: sideSnapshot(folders.after, "after", path, current) }
}

const snapshotsOf = (change: Change): ReadonlyArray<Snapshot> => {
  if (change.status === "added") return [change.after]

  if (change.status === "deleted") return [change.before]

  return [change.before, change.after]
}

const binarySnapshots = (change: Change): ReadonlyArray<Snapshot> => snapshotsOf(change).filter((snapshot) => isBinary(snapshot.bytes))

export interface Diffed {
  readonly changes: ReadonlyArray<Change>
  readonly skipped: ReadonlyArray<Skipped>
}

export const diffChanges = (
  folders: { readonly before: string; readonly after: string },
  old: ReadonlyMap<string, Uint8Array>,
  current: ReadonlyMap<string, Uint8Array>
): Diffed => {
  const changes = [...new Set([...old.keys(), ...current.keys()])].toSorted().flatMap((path) => {
    const change = changeOf(folders, path, old.get(path), current.get(path))

    return change === undefined ? [] : [change]
  })

  return {
    changes: changes.filter((change) => binarySnapshots(change).length === 0),
    skipped: changes.flatMap((change) =>
      binarySnapshots(change).map((snapshot): Skipped => ({ path: snapshot.original, reason: "binary" }))
    )
  }
}

export type PrepareError =
  | { readonly kind: "NoText" }
  | { readonly kind: "UnknownEncoding"; readonly paths: ReadonlyArray<string>; readonly encoding?: string }

const encodingFor = (
  snapshots: ReadonlyArray<Snapshot>,
  encoding: string | undefined
): Result.Result<(snapshot: Snapshot) => string, PrepareError> => {
  const others = snapshots.filter((snapshot) => !isUtf8(snapshot.bytes))

  if (others.length === 0) {
    return Result.succeed(() => "utf-8")
  }

  if (encoding === undefined) {
    return Result.fail({ kind: "UnknownEncoding", paths: others.map((snapshot) => snapshot.original) })
  }

  const undecodable = others.filter((snapshot) => !canDecode(snapshot.bytes, encoding))

  return undecodable.length > 0
    ? Result.fail({ kind: "UnknownEncoding", paths: undecodable.map((snapshot) => snapshot.original), encoding })
    : Result.succeed((snapshot) => (isUtf8(snapshot.bytes) ? "utf-8" : encoding))
}

export interface Prepared {
  readonly snapshots: ReadonlyArray<Snapshot>
  readonly layout:
    | { readonly kind: "file" | "folder"; readonly files: ReadonlyArray<ManifestFile> }
    | {
        readonly kind: "diff"
        readonly files: ReadonlyArray<DiffManifestFile>
        readonly diff: { readonly before: string; readonly after: string; readonly pairs: ReadonlyArray<DiffPair> }
      }
  readonly skipped: ReadonlyArray<Skipped>
}

const byPath: Order.Order<Skipped> = Order.mapInput(Order.String, (skipped: Skipped) => skipped.path)

const fileOf = (snapshot: Snapshot, encoding: string): ManifestFile => ({ path: snapshot.path, snapshot: snapshot.snapshot, encoding })

const diffLayout = (
  collected: Extract<Collected, { readonly kind: "diff" }>,
  encodingOf: (snapshot: Snapshot) => string
): Prepared["layout"] => {
  const files: Array<DiffManifestFile> = []

  const place = (snapshot: Snapshot, side: DiffSide): number => {
    files.push({ ...fileOf(snapshot, encodingOf(snapshot)), side })

    return files.length - 1
  }

  const pairs = collected.changes.map((change): DiffPair => {
    if (change.status === "added") return { path: change.path, status: change.status, before: null, after: place(change.after, "after") }

    if (change.status === "deleted")
      return { path: change.path, status: change.status, before: place(change.before, "before"), after: null }
    const before = place(change.before, "before")

    return { path: change.path, status: change.status, before, after: place(change.after, "after") }
  })

  return { kind: "diff", files, diff: { before: collected.before, after: collected.after, pairs } }
}

export const prepareSnapshots = (collected: Collected, encoding?: string): Result.Result<Prepared, PrepareError> => {
  const all = collected.kind === "diff" ? collected.changes.flatMap((change) => snapshotsOf(change)) : collected.snapshots
  const snapshots = all.filter((snapshot) => !isBinary(snapshot.bytes))

  if (snapshots.length === 0) {
    return Result.fail({ kind: "NoText" })
  }

  const binary = all
    .filter((snapshot) => isBinary(snapshot.bytes))
    .map((snapshot): Skipped => ({ path: snapshot.original, reason: "binary" }))

  return Result.map(encodingFor(snapshots, encoding), (encodingOf) => ({
    snapshots,
    layout:
      collected.kind === "diff"
        ? diffLayout(collected, encodingOf)
        : { kind: collected.kind, files: snapshots.map((snapshot) => fileOf(snapshot, encodingOf(snapshot))) },
    skipped: Arr.sort([...collected.skipped, ...binary], byPath)
  }))
}

export const buildManifest = (
  prepared: Prepared,
  record: {
    readonly runId: string
    readonly startTime: string
    readonly targets: ReadonlyArray<string>
    readonly tool: { readonly name: string; readonly version: string }
    readonly criteria: ReadonlyArray<ManifestCriterion>
  }
): Manifest => ({ ...record, ...prepared.layout })
