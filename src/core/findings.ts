/**
 * サブエージェントが観点ごとに書く指摘のファイル(`.work/findings/<観点>.json`)。
 *
 * サブエージェントが直接SARIFを書くと間違えやすいので、平らなJSONを書かせ、
 * `finish`がこれを検証してSARIFにまとめる。
 */
import { array, JsonError, nonEmptyString, object, oneOf, optional, parseJson, positiveInteger, type JsonObject } from "./json-reader.ts"
import type { Manifest, ManifestCriterion, ManifestFile } from "./manifest.ts"
import { readRegion } from "./parse-run.ts"
import type { DiffSide, Level, Region } from "./review-run.ts"

/** 検証済みの指摘。`guid`は`finish`が振る。 */
export interface FindingDraft {
  readonly criterionId: string
  readonly level: Level
  readonly message: string
  /** `manifest.files`の添字。 */
  readonly fileIndex: number
  readonly region: Region
}

export type FindingsResult =
  | { readonly ok: true; readonly findings: ReadonlyArray<FindingDraft> }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> }

/** 候補(`manifest.files`の添字)から、指定の側のファイルを選ぶ。選べなければ誤りの文を返す。 */
const pickSide = (
  files: ReadonlyArray<ManifestFile>,
  candidates: ReadonlyArray<number>,
  side: DiffSide | undefined,
  path: string
): number | string => {
  if (side !== undefined) {
    return candidates.find((at) => files[at]?.side === side) ?? `${path}.side: このファイルの${side}側はレビュー対象にありません`
  }
  const [only, ...rest] = candidates
  return only !== undefined && rest.length === 0 ? only : `${path}.side: 変更前と変更後の両方があるので、beforeかafterを書いてください`
}

const fileOf = (manifest: Manifest, json: JsonObject, path: string): number | string => {
  const file = nonEmptyString(json["file"], `${path}.file`)
  const side = optional(json["side"], (v) => oneOf(v, ["before", "after"], `${path}.side`))
  const candidates = manifest.files.flatMap((entry, at) => (entry.path === file ? [at] : []))
  const [first] = candidates
  if (first === undefined) {
    return `${path}.file: レビュー対象のファイルではありません(${file})`
  }
  return manifest.kind === "diff" ? pickSide(manifest.files, candidates, side, path) : first
}

const readFinding = (manifest: Manifest, criterion: ManifestCriterion, value: unknown, path: string): FindingDraft | string => {
  try {
    const json = object(value, path)
    const fileIndex = fileOf(manifest, json, path)
    if (typeof fileIndex === "string") {
      return fileIndex
    }
    positiveInteger(json["startLine"], `${path}.startLine`)
    return {
      criterionId: criterion.id,
      level: optional(json["level"], (v) => oneOf(v, ["error", "warning", "note"], `${path}.level`)) ?? "warning",
      message: nonEmptyString(json["message"], `${path}.message`),
      fileIndex,
      region: readRegion(json, path)
    }
  } catch (error) {
    if (error instanceof JsonError) {
      return error.message
    }
    throw error
  }
}

/** 1つの観点の指摘ファイルを読む。誤りは全部集めて返す。 */
export const parseFindings = (manifest: Manifest, criterion: ManifestCriterion, text: string): FindingsResult => {
  try {
    const json = object(parseJson(text, criterion.findings), criterion.findings)
    const declared = nonEmptyString(json["criterion"], "criterion")
    if (declared !== criterion.id) {
      return { ok: false, errors: [`criterion: ${criterion.id}であるべきところが${declared}です`] }
    }
    const read = array(json["findings"], "findings").map((finding, at) => readFinding(manifest, criterion, finding, `findings[${at}]`))
    const errors = read.filter((item): item is string => typeof item === "string")
    return errors.length > 0
      ? { ok: false, errors }
      : { ok: true, findings: read.filter((item): item is FindingDraft => typeof item !== "string") }
  } catch (error) {
    if (error instanceof JsonError) {
      return { ok: false, errors: [error.message] }
    }
    throw error
  }
}
