import { Result } from "effect"
import {
  array,
  fail,
  nonEmptyString,
  object,
  oneOf,
  optional,
  parseJson,
  positiveInteger,
  type JsonObject,
  type Read
} from "./json-reader.ts"
import type { DiffManifestFile, Manifest, ManifestCriterion } from "./manifest.ts"
import { readRegion } from "./parse-run.ts"
import type { DiffSide, Level, Region } from "./review-run.ts"

export interface FindingDraft {
  readonly criterionId: string
  readonly level: Level
  readonly message: string
  readonly fileIndex: number
  readonly region: Region
}

export type FindingsResult =
  | { readonly ok: true; readonly findings: ReadonlyArray<FindingDraft> }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> }

const pickSide = (
  files: ReadonlyArray<DiffManifestFile>,
  candidates: ReadonlyArray<number>,
  side: DiffSide | undefined,
  path: string
): Read<number> => {
  if (side !== undefined) {
    const found = candidates.find((at) => files[at]?.side === side)
    return found === undefined ? fail(`${path}.side`, `このファイルの${side}側はレビュー対象にありません`) : Result.succeed(found)
  }
  const [only, ...rest] = candidates
  return only !== undefined && rest.length === 0
    ? Result.succeed(only)
    : fail(`${path}.side`, "変更前と変更後の両方があるので、beforeかafterを書いてください")
}

const fileOf = (manifest: Manifest, json: JsonObject, path: string): Read<number> =>
  Result.gen(function* () {
    const file = yield* nonEmptyString(json["file"], `${path}.file`)
    const side = yield* optional(json["side"], (v) => oneOf(v, ["before", "after"], `${path}.side`))
    const candidates = manifest.files.flatMap((entry, at) => (entry.path === file ? [at] : []))
    const [first] = candidates
    if (first === undefined) {
      return yield* fail(`${path}.file`, `レビュー対象のファイルではありません(${file})`)
    }
    return manifest.kind === "diff" ? yield* pickSide(manifest.files, candidates, side, path) : first
  })

const readFinding = (manifest: Manifest, criterion: ManifestCriterion, value: unknown, path: string): Read<FindingDraft> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const fileIndex = yield* fileOf(manifest, json, path)
    yield* positiveInteger(json["startLine"], `${path}.startLine`)
    return {
      criterionId: criterion.id,
      level: (yield* optional(json["level"], (v) => oneOf(v, ["error", "warning", "note"], `${path}.level`))) ?? "warning",
      message: yield* nonEmptyString(json["message"], `${path}.message`),
      fileIndex,
      region: yield* readRegion(json, path)
    }
  })

const readFindings = (manifest: Manifest, criterion: ManifestCriterion, text: string): Read<ReadonlyArray<Read<FindingDraft>>> =>
  Result.gen(function* () {
    const json = yield* object(yield* parseJson(text, criterion.findings), criterion.findings)
    const declared = yield* nonEmptyString(json["criterion"], "criterion")
    if (declared !== criterion.id) {
      return yield* Result.fail(`criterion: ${criterion.id}であるべきところが${declared}です`)
    }
    const findings = yield* array(json["findings"], "findings")
    return findings.map((finding, at) => readFinding(manifest, criterion, finding, `findings[${at}]`))
  })

export const parseFindings = (manifest: Manifest, criterion: ManifestCriterion, text: string): FindingsResult => {
  const read = readFindings(manifest, criterion, text)
  if (Result.isFailure(read)) {
    return { ok: false, errors: [read.failure] }
  }
  const errors = read.success.flatMap((finding) => (Result.isFailure(finding) ? [finding.failure] : []))
  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, findings: read.success.flatMap((finding) => (Result.isSuccess(finding) ? [finding.success] : [])) }
}
