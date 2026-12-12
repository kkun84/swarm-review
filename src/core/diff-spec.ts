import { Array as Arr, Result } from "effect"
import { array, fail, nonEmptyString, object, oneOf, optional, parseJson, string, type JsonObject, type Read } from "./json-reader.ts"
import { AFTER_DIR, BEFORE_DIR, DIFF_FILE } from "./manifest.ts"
import { isSafeRelativePath, isWorkspacePath, joinPath, normalizePath } from "./paths.ts"
import {
  DIFF_STATUSES,
  diffPair,
  type DiffPairOf,
  type DiffBaseline,
  type DiffSide,
  type DiffState,
  type DiffStatus,
  type Revision
} from "./review-run.ts"

export type DiffChange = DiffPairOf<string>

export interface DiffSpec {
  readonly before: DiffBaseline
  readonly after: DiffState
  readonly folders: { readonly [side in DiffSide]: string }
  readonly changes: ReadonlyArray<DiffChange>
}

export type DiffSpecResult = { readonly ok: true; readonly spec: DiffSpec } | { readonly ok: false; readonly errors: ReadonlyArray<string> }

export const readRevision = (json: JsonObject, path: string): Read<Revision> =>
  Result.gen(function* () {
    const repositoryUri = yield* nonEmptyString(json["repositoryUri"], `${path}.repositoryUri`)

    if (!URL.canParse(repositoryUri)) {
      return yield* fail(`${path}.repositoryUri`, `絶対URIではありません(${repositoryUri})`)
    }

    const revisionId = yield* nonEmptyString(json["revisionId"], `${path}.revisionId`)
    const branch = yield* optional(json["branch"], (v) => nonEmptyString(v, `${path}.branch`))

    return { repositoryUri, revisionId, ...(branch === undefined ? {} : { branch }) }
  })

const readLabel = (json: JsonObject, path: string): Read<{ readonly label?: string }> =>
  Result.map(
    optional(json["label"], (v) => string(v, `${path}.label`)),
    (label) => (label === undefined || label === "" ? {} : { label })
  )

const readWorkingTree = (value: unknown, path: string): Read<string> =>
  Result.flatMap(string(value, path), (text) => {
    const folder = normalizePath(text)

    return isWorkspacePath(folder) ? Result.succeed(folder) : fail(path, `ワークスペースの中のフォルダを相対パスで書いてください(${text})`)
  })

const readBefore = (json: JsonObject): Read<DiffBaseline> =>
  Result.gen(function* () {
    const revision = yield* readRevision(json, "before")

    return { ...(yield* readLabel(json, "before")), revision }
  })

const readAfter = (json: JsonObject): Read<DiffState> =>
  Result.gen(function* () {
    const label = yield* readLabel(json, "after")

    if (json["workingTree"] === undefined) {
      return { ...label, revision: yield* readRevision(json, "after") }
    }

    if (json["revisionId"] !== undefined) {
      return yield* fail("after", "workingTreeとrevisionIdは、どちらか一方だけを書きます")
    }

    return { ...label, workingTree: yield* readWorkingTree(json["workingTree"], "after.workingTree") }
  })

const filePath = (value: unknown, path: string): Read<string | null> =>
  value === undefined || value === null
    ? Result.succeed(null)
    : Result.flatMap(string(value, path), (text) => {
        const normalized = normalizePath(text)

        return isSafeRelativePath(normalized)
          ? Result.succeed(normalized)
          : fail(path, `状態のフォルダの中のファイルを相対パスで書いてください(${text})`)
      })

const readStatusPair = <A>(
  value: unknown,
  path: string,
  readSide: (side: unknown, sidePath: string, name: DiffSide) => Read<A | null>,
  mismatch: (status: DiffStatus) => string
): Read<DiffPairOf<A>> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const status = yield* oneOf(json["status"], DIFF_STATUSES, `${path}.status`)
    const before = yield* readSide(json["before"], `${path}.before`, "before")
    const after = yield* readSide(json["after"], `${path}.after`, "after")

    return diffPair(status, before, after) ?? (yield* fail(path, mismatch(status)))
  })

const ONE_SIDED: ReadonlyMap<DiffStatus, string> = new Map([
  ["added", "addedにはafterだけを書きます"],
  ["deleted", "deletedにはbeforeだけを書きます"]
])

const readChange = (value: unknown, path: string): Read<DiffChange> =>
  readStatusPair(value, path, filePath, (status) => ONE_SIDED.get(status) ?? `${status}にはbeforeとafterの両方を書きます`)

const duplicatedAfters = (changes: ReadonlyArray<DiffChange>): ReadonlyArray<string> => {
  const afters = changes.map((change) => change.after)

  return changes.flatMap((change, at) =>
    change.after !== null && afters.indexOf(change.after) !== at
      ? [`changes[${at}].after: 変更後の同じファイルが、2つ以上の変更にあります(${change.after})`]
      : []
  )
}

const readSpec = (
  json: JsonObject,
  workDirectory: string
): Read<Omit<DiffSpec, "changes"> & { readonly changes: ReadonlyArray<unknown> }> =>
  Result.gen(function* () {
    const before = yield* readBefore(yield* object(json["before"], "before"))
    const after = yield* readAfter(yield* object(json["after"], "after"))

    return {
      before,
      after,
      folders: { before: joinPath(workDirectory, BEFORE_DIR), after: after.workingTree ?? joinPath(workDirectory, AFTER_DIR) },
      changes: yield* array(json["changes"], "changes")
    }
  })

export const parseDiffSpec = (text: string, workDirectory: string): DiffSpecResult => {
  const read = Result.flatMap(
    Result.flatMap(parseJson(text, DIFF_FILE), (json) => object(json, DIFF_FILE)),
    (json) => readSpec(json, workDirectory)
  )

  if (Result.isFailure(read)) {
    return { ok: false, errors: [read.failure] }
  }

  const [changes, errors] = Arr.separate(read.success.changes.map((change, at) => readChange(change, `changes[${at}]`)))
  const all = [...errors, ...duplicatedAfters(changes)]

  return all.length > 0 ? { ok: false, errors: all } : { ok: true, spec: { ...read.success, changes } }
}
