import { Result } from "effect"
import { arrayOf, boolean, fail, nonEmptyString, object, oneOf, parseJson, string, type JsonObject, type Read } from "./json-reader.ts"
import { isSafeRelativePath } from "./paths.ts"
import type { ReviewKind, Target } from "./review-run.ts"

export const MANIFEST_FILE = "manifest.json"
export const FINDINGS_DIR = "findings"
export const DIFF_FILE = "diff.json"
export const BEFORE_DIR = "before"
export const AFTER_DIR = "after"
export const CRITERIA_DIR = "criteria"

export interface ManifestCriterion {
  readonly id: string
  readonly name: string
  readonly snapshot: string
  readonly findings: string
}

interface ManifestRecord {
  readonly runId: string
  readonly startTime: string
  readonly historyFolder: string
  readonly tool: { readonly name: string; readonly version: string }
  readonly criteria: ReadonlyArray<ManifestCriterion>
}

export type Manifest =
  | (ManifestRecord & { readonly kind: "paths"; readonly targets: ReadonlyArray<Target> })
  | (ManifestRecord & { readonly kind: "diff" })

export const renderManifest = (manifest: Manifest): string => `${JSON.stringify(manifest, undefined, 2)}\n`

const pathUnder = (value: unknown, prefix: string, path: string): Read<string> =>
  Result.flatMap(nonEmptyString(value, path), (text) =>
    isSafeRelativePath(text) && text.startsWith(`${prefix}/`)
      ? Result.succeed(text)
      : fail(path, `${prefix}/の中を指す相対パスではありません(${text})`)
  )

const workspaceFolder = (value: unknown, path: string): Read<string> =>
  Result.flatMap(nonEmptyString(value, path), (text) =>
    isSafeRelativePath(text) ? Result.succeed(text) : fail(path, `ワークスペースの中のフォルダを指す相対パスではありません(${text})`)
  )

const readCriterion = (value: unknown, path: string): Read<ManifestCriterion> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    return {
      id: yield* nonEmptyString(json["id"], `${path}.id`),
      name: yield* string(json["name"], `${path}.name`),
      snapshot: yield* pathUnder(json["snapshot"], CRITERIA_DIR, `${path}.snapshot`),
      findings: yield* pathUnder(json["findings"], FINDINGS_DIR, `${path}.findings`)
    }
  })

const readTarget = (value: unknown, path: string): Read<Target> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    return { path: yield* string(json["path"], `${path}.path`), directory: yield* boolean(json["directory"], `${path}.directory`) }
  })

export type ManifestResult = { readonly ok: true; readonly manifest: Manifest } | { readonly ok: false; readonly reason: string }

const readManifest = (json: JsonObject): Read<Manifest> =>
  Result.gen(function* () {
    const tool = yield* object(json["tool"], "tool")
    const kind = yield* oneOf<ReviewKind>(json["kind"], ["paths", "diff"], "kind")

    const record: ManifestRecord = {
      runId: yield* nonEmptyString(json["runId"], "runId"),
      startTime: yield* nonEmptyString(json["startTime"], "startTime"),
      historyFolder: yield* workspaceFolder(json["historyFolder"], "historyFolder"),
      tool: { name: yield* nonEmptyString(tool["name"], "tool.name"), version: yield* string(tool["version"], "tool.version") },
      criteria: yield* arrayOf(json["criteria"], "criteria", readCriterion)
    }

    if (kind === "diff") {
      return json["targets"] === undefined ? { ...record, kind } : yield* fail("targets", "差分のレビューでは書けません")
    }

    return { ...record, kind, targets: yield* arrayOf(json["targets"], "targets", readTarget) }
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
