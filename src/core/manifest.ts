import { Result } from "effect"
import { arrayOf, fail, nonEmptyString, object, oneOf, optional, parseJson, string, type JsonObject, type Read } from "./json-reader.ts"
import { isSafeRelativePath } from "./paths.ts"
import { diffPair, type DiffInfo, type DiffSide, type DiffStatus, type ReviewKind } from "./review-run.ts"

export const WORK_DIR = ".work"
export const MANIFEST_FILE = `${WORK_DIR}/manifest.json`
export const FINDINGS_DIR = `${WORK_DIR}/findings`

export interface ManifestCriterion {
  readonly id: string
  readonly name: string
  readonly snapshot: string
  readonly findings: string
}

export interface ManifestFile {
  readonly path: string
  readonly snapshot: string
  readonly encoding: string
}

export interface DiffManifestFile extends ManifestFile {
  readonly side: DiffSide
}

interface ManifestRecord {
  readonly runId: string
  readonly startTime: string
  readonly targets: ReadonlyArray<string>
  readonly tool: { readonly name: string; readonly version: string }
  readonly criteria: ReadonlyArray<ManifestCriterion>
}

export type Manifest =
  | (ManifestRecord & { readonly kind: "file" | "folder"; readonly files: ReadonlyArray<ManifestFile> })
  | (ManifestRecord & { readonly kind: "diff"; readonly files: ReadonlyArray<DiffManifestFile>; readonly diff: DiffInfo })

export const renderManifest = (manifest: Manifest): string => {
  const json =
    manifest.kind === "diff"
      ? { ...manifest, diff: { ...manifest.diff, pairs: manifest.diff.pairs.map(({ path, status }) => ({ path, status })) } }
      : manifest

  return `${JSON.stringify(json, undefined, 2)}\n`
}

const pathUnder = (value: unknown, prefix: string, path: string): Read<string> =>
  Result.flatMap(nonEmptyString(value, path), (text) =>
    isSafeRelativePath(text) && text.startsWith(`${prefix}/`)
      ? Result.succeed(text)
      : fail(path, `${prefix}/の中を指す相対パスではありません(${text})`)
  )

const readFile = (value: unknown, path: string): Read<ManifestFile & { readonly side: DiffSide | undefined }> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    return {
      path: yield* nonEmptyString(json["path"], `${path}.path`),
      snapshot: yield* pathUnder(json["snapshot"], "snapshot", `${path}.snapshot`),
      encoding: yield* nonEmptyString(json["encoding"], `${path}.encoding`),
      side: yield* optional(json["side"], (v) => oneOf(v, ["before", "after"], `${path}.side`))
    }
  })

const readCriterion = (value: unknown, path: string): Read<ManifestCriterion> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    return {
      id: yield* nonEmptyString(json["id"], `${path}.id`),
      name: yield* string(json["name"], `${path}.name`),
      snapshot: yield* pathUnder(json["snapshot"], "criteria", `${path}.snapshot`),
      findings: yield* pathUnder(json["findings"], FINDINGS_DIR, `${path}.findings`)
    }
  })

const STATUSES: ReadonlyArray<DiffStatus> = ["added", "deleted", "modified"]

const diffFiles = (files: ReadonlyArray<ManifestFile & { readonly side: DiffSide | undefined }>): Read<ReadonlyArray<DiffManifestFile>> =>
  Result.all(
    files.map(({ side, ...file }, at) =>
      side === undefined ? fail(`files[${at}].side`, "差分のレビューでは必要です") : Result.succeed({ ...file, side })
    )
  )

const plainFiles = (files: ReadonlyArray<ManifestFile & { readonly side: DiffSide | undefined }>): Read<ReadonlyArray<ManifestFile>> =>
  Result.all(
    files.map(({ side, ...file }, at) =>
      side === undefined ? Result.succeed(file) : fail(`files[${at}].side`, "差分のレビューでだけ書けます")
    )
  )

const readDiff = (value: unknown, files: ReadonlyArray<DiffManifestFile>): Read<DiffInfo> =>
  Result.gen(function* () {
    const json = yield* object(value, "diff")
    const indexes = new Map(files.map((file, at) => [`${file.side}:${file.path}`, at]))
    const at = (side: DiffSide, path: string): number | null => indexes.get(`${side}:${path}`) ?? null

    const pairs = yield* arrayOf(json["pairs"], "diff.pairs", (pair, path) =>
      Result.gen(function* () {
        const item = yield* object(pair, path)
        const pairPath = yield* nonEmptyString(item["path"], `${path}.path`)
        const status = yield* oneOf(item["status"], STATUSES, `${path}.status`)

        return (
          diffPair(pairPath, status, at("before", pairPath), at("after", pairPath)) ??
          (yield* fail(path, `statusが${status}なのに、filesの変更前と変更後のファイルと合いません`))
        )
      })
    )

    return {
      before: yield* nonEmptyString(json["before"], "diff.before"),
      after: yield* nonEmptyString(json["after"], "diff.after"),
      pairs
    }
  })

export type ManifestResult = { readonly ok: true; readonly manifest: Manifest } | { readonly ok: false; readonly reason: string }

const readManifest = (json: JsonObject): Read<Manifest> =>
  Result.gen(function* () {
    const tool = yield* object(json["tool"], "tool")
    const kind = yield* oneOf<ReviewKind>(json["kind"], ["file", "folder", "diff"], "kind")
    const files = yield* arrayOf(json["files"], "files", readFile)

    const record: ManifestRecord = {
      runId: yield* nonEmptyString(json["runId"], "runId"),
      startTime: yield* nonEmptyString(json["startTime"], "startTime"),
      targets: yield* arrayOf(json["targets"], "targets", string),
      tool: { name: yield* nonEmptyString(tool["name"], "tool.name"), version: yield* string(tool["version"], "tool.version") },
      criteria: yield* arrayOf(json["criteria"], "criteria", readCriterion)
    }

    if (kind !== "diff") {
      return json["diff"] === undefined
        ? { ...record, kind, files: yield* plainFiles(files) }
        : yield* fail("diff", "差分のレビューでだけ書けます")
    }

    const sided = yield* diffFiles(files)

    return { ...record, kind, files: sided, diff: yield* readDiff(json["diff"], sided) }
  })

export const parseManifest = (text: string): ManifestResult =>
  Result.match(
    Result.flatMap(
      Result.flatMap(parseJson(text, MANIFEST_FILE), (json) => object(json, MANIFEST_FILE)),
      readManifest
    ),
    {
      onSuccess: (manifest): ManifestResult => ({ ok: true, manifest }),
      onFailure: (reason): ManifestResult => ({ ok: false, reason })
    }
  )
