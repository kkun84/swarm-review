import { array, nonEmptyString, object, oneOf, optional, parseJson, string } from "./json-reader.ts"
import type { DiffSide, DiffStatus, ReviewKind } from "./review-run.ts"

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
  readonly side?: DiffSide
}

export interface ManifestPair {
  readonly path: string
  readonly status: DiffStatus
}

export interface Manifest {
  readonly runId: string
  readonly kind: ReviewKind
  readonly startTime: string
  readonly targets: ReadonlyArray<string>
  readonly tool: { readonly name: string; readonly version: string }
  readonly criteria: ReadonlyArray<ManifestCriterion>
  readonly files: ReadonlyArray<ManifestFile>
  readonly diff?: { readonly before: string; readonly after: string; readonly pairs: ReadonlyArray<ManifestPair> }
}

export const renderManifest = (manifest: Manifest): string => `${JSON.stringify(manifest, undefined, 2)}\n`

const readFile = (value: unknown, path: string): ManifestFile => {
  const json = object(value, path)
  const side = optional(json["side"], (v) => oneOf(v, ["before", "after"], `${path}.side`))
  return {
    path: nonEmptyString(json["path"], `${path}.path`),
    snapshot: nonEmptyString(json["snapshot"], `${path}.snapshot`),
    encoding: nonEmptyString(json["encoding"], `${path}.encoding`),
    ...(side === undefined ? {} : { side })
  }
}

const readCriterion = (value: unknown, path: string): ManifestCriterion => {
  const json = object(value, path)
  return {
    id: nonEmptyString(json["id"], `${path}.id`),
    name: string(json["name"], `${path}.name`),
    snapshot: nonEmptyString(json["snapshot"], `${path}.snapshot`),
    findings: nonEmptyString(json["findings"], `${path}.findings`)
  }
}

const readDiff = (value: unknown): Manifest["diff"] => {
  const json = object(value, "diff")
  return {
    before: nonEmptyString(json["before"], "diff.before"),
    after: nonEmptyString(json["after"], "diff.after"),
    pairs: array(json["pairs"], "diff.pairs").map((pair, at) => {
      const item = object(pair, `diff.pairs[${at}]`)
      return {
        path: nonEmptyString(item["path"], `diff.pairs[${at}].path`),
        status: oneOf(item["status"], ["added", "deleted", "modified"], `diff.pairs[${at}].status`)
      }
    })
  }
}

export const parseManifest = (text: string): Manifest => {
  const json = object(parseJson(text, MANIFEST_FILE), MANIFEST_FILE)
  const tool = object(json["tool"], "tool")
  const diff = optional(json["diff"], readDiff)
  return {
    runId: nonEmptyString(json["runId"], "runId"),
    kind: oneOf(json["kind"], ["file", "folder", "diff"], "kind"),
    startTime: nonEmptyString(json["startTime"], "startTime"),
    targets: array(json["targets"], "targets").map((target, at) => string(target, `targets[${at}]`)),
    tool: { name: nonEmptyString(tool["name"], "tool.name"), version: string(tool["version"], "tool.version") },
    criteria: array(json["criteria"], "criteria").map((criterion, at) => readCriterion(criterion, `criteria[${at}]`)),
    files: array(json["files"], "files").map((file, at) => readFile(file, `files[${at}]`)),
    ...(diff === undefined ? {} : { diff })
  }
}
