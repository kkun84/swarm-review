import { Array as Arr, Result } from "effect"
import { array, fail, nonEmptyString, object, oneOf, optional, parseJson, string, type JsonObject, type Read } from "./json-reader.ts"
import { DIFF_FILE } from "./manifest.ts"
import { isSafeRelativePath, isWorkspacePath, normalizePath } from "./paths.ts"
import {
  DIFF_STATUSES,
  diffPair,
  type DiffPairOf,
  type DiffBaseline,
  type DiffSide,
  type DiffState,
  type DiffStatus,
  type VersionControl
} from "./review-run.ts"

export type DiffChange = DiffPairOf<string>

export interface DiffSpec {
  readonly before: DiffBaseline
  readonly after: DiffState
  readonly beforeRevision?: VersionControl
  readonly afterRevision?: VersionControl
  readonly changes: ReadonlyArray<DiffChange>
}

export type DiffSpecResult = { readonly ok: true; readonly spec: DiffSpec } | { readonly ok: false; readonly errors: ReadonlyArray<string> }

export const readVersionControl = (json: JsonObject, path: string): Read<VersionControl> =>
  Result.gen(function* () {
    const repositoryUri = yield* nonEmptyString(json["repositoryUri"], `${path}.repositoryUri`)

    if (!URL.canParse(repositoryUri)) {
      return yield* fail(`${path}.repositoryUri`, `絶対URIではありません(${repositoryUri})`)
    }

    const revisionId = yield* optional(json["revisionId"], (v) => nonEmptyString(v, `${path}.revisionId`))
    const branch = yield* optional(json["branch"], (v) => nonEmptyString(v, `${path}.branch`))

    return {
      repositoryUri,
      ...(revisionId === undefined ? {} : { revisionId }),
      ...(branch === undefined ? {} : { branch })
    }
  })

const readState = (json: JsonObject, path: string): Read<DiffState> =>
  Result.gen(function* () {
    const text = yield* string(json["path"], `${path}.path`)
    const statePath = normalizePath(text)

    if (!isWorkspacePath(statePath)) {
      return yield* fail(`${path}.path`, `ワークスペースの中のフォルダを相対パスで書いてください(${text})`)
    }

    const label = yield* optional(json["label"], (v) => string(v, `${path}.label`))

    return label === undefined || label === "" ? { path: statePath } : { path: statePath, label }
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

const readBaseline = (json: JsonObject, workDirectory: string): Read<DiffBaseline> =>
  Result.gen(function* () {
    const state = yield* readState(json, "before")

    if (!state.path.startsWith(`${workDirectory}/`)) {
      return yield* fail(
        "before.path",
        `変更前は、コミットかリビジョンを${workDirectory}の中に取り出したフォルダを書いてください(${state.path === "" ? "." : state.path})`
      )
    }

    if (state.label === undefined) {
      return yield* fail("before.label", "変更前のコミットかリビジョンを書いてください")
    }

    return { path: state.path, label: state.label }
  })

const readRevision = (state: JsonObject, path: string): Read<VersionControl | undefined> =>
  optional(state["versionControl"], (v) =>
    Result.flatMap(object(v, `${path}.versionControl`), (revision) => readVersionControl(revision, `${path}.versionControl`))
  )

const readSpec = (
  json: JsonObject,
  workDirectory: string
): Read<Omit<DiffSpec, "changes"> & { readonly changes: ReadonlyArray<unknown> }> =>
  Result.gen(function* () {
    const beforeJson = yield* object(json["before"], "before")
    const afterJson = yield* object(json["after"], "after")
    const before = yield* readBaseline(beforeJson, workDirectory)
    const after = yield* readState(afterJson, "after")

    if (before.path === after.path) {
      return yield* fail("after.path", "変更前と変更後に同じフォルダが書かれています")
    }

    const beforeRevision = yield* readRevision(beforeJson, "before")
    const afterRevision = yield* readRevision(afterJson, "after")

    return {
      before,
      after,
      ...(beforeRevision === undefined ? {} : { beforeRevision }),
      ...(afterRevision === undefined ? {} : { afterRevision }),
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
