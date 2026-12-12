import { Array as Arr, Result } from "effect"
import { array, fail, nonEmptyString, object, oneOf, optional, parseJson, positiveInteger, type Read } from "./json-reader.ts"
import type { Manifest, ManifestCriterion } from "./manifest.ts"
import { readRegion } from "./parse-run.ts"
import { isSafeRelativePath, normalizePath } from "./paths.ts"
import type { DiffSide, Level, Region } from "./review-run.ts"

export interface FileLocation {
  readonly side: DiffSide | undefined
  readonly path: string
}

export interface FindingDraft {
  readonly criterionId: string
  readonly level: Level
  readonly message: string
  readonly location: FileLocation
  readonly region: Region
  readonly source: string
}

export type FindingsResult =
  | { readonly ok: true; readonly findings: ReadonlyArray<FindingDraft> }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> }

const locationOf = (manifest: Manifest, file: unknown, side: unknown, path: string): Read<FileLocation> =>
  Result.gen(function* () {
    const text = yield* nonEmptyString(file, `${path}.file`)
    const normalized = normalizePath(text)

    if (!isSafeRelativePath(normalized)) {
      return yield* fail(`${path}.file`, `ファイルを相対パスで書いてください(${text})`)
    }

    if (manifest.kind !== "diff") {
      return side === undefined ? { side: undefined, path: normalized } : yield* fail(`${path}.side`, "差分のレビューでだけ書けます")
    }

    const chosen = yield* optional(side, (v) => oneOf<DiffSide>(v, ["before", "after"], `${path}.side`))

    return { side: chosen ?? "after", path: normalized }
  })

const readFinding = (manifest: Manifest, criterion: ManifestCriterion, value: unknown, path: string): Read<FindingDraft> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const location = yield* locationOf(manifest, json["file"], json["side"], path)
    yield* positiveInteger(json["startLine"], `${path}.startLine`)

    return {
      criterionId: criterion.id,
      level: (yield* optional(json["level"], (v) => oneOf(v, ["error", "warning", "note"], `${path}.level`))) ?? "warning",
      message: yield* nonEmptyString(json["message"], `${path}.message`),
      location,
      region: yield* readRegion(json, path),
      source: `${criterion.findings}: ${path}`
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

  const [findings, errors] = Arr.separate(read.success)

  return errors.length > 0 ? { ok: false, errors } : { ok: true, findings }
}
