import { Array as Arr, Result } from "effect"
import { hasLineBreak, offsetsOf, type Fix } from "./fix.ts"
import { arrayOf, fail, nonEmptyString, object, oneOf, optional, parseJson, positiveInteger, string, type Read } from "./json-reader.ts"
import type { Manifest, ManifestCriterion } from "./manifest.ts"
import { readRegion } from "./parse-run.ts"
import { describeLines, describeRanges, linesOutside } from "./line-range.ts"
import type { ChangedLines } from "./patch.ts"
import { isSafeRelativePath, normalizePath } from "./paths.ts"
import { lineSpan, type Level, type Region } from "./review-run.ts"

interface FileLocation {
  readonly side: "after" | undefined
  readonly path: string
}

export interface FindingDraft {
  readonly ruleId: string
  readonly level: Level
  readonly message: string
  readonly location: FileLocation
  readonly region: Region
  readonly fix?: Fix
  readonly source: string
}

type FindingsResult =
  | { readonly ok: true; readonly findings: ReadonlyArray<FindingDraft> }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> }

const locationOf = (manifest: Manifest, file: unknown, path: string): Read<FileLocation> =>
  Result.gen(function* () {
    const text = yield* nonEmptyString(file, `${path}.file`)
    const normalized = normalizePath(text)

    if (!isSafeRelativePath(normalized)) {
      return yield* fail(`${path}.file`, `ファイルを相対パスで書いてください(${text})`)
    }

    return { side: manifest.kind === "diff" ? "after" : undefined, path: normalized }
  })

const readFixLine = (value: unknown, path: string): Read<string> =>
  Result.flatMap(string(value, path), (line) =>
    hasLineBreak(line) ? fail(path, "1つの要素に改行があります。1行を1つの要素に書いてください") : Result.succeed(line)
  )

const readFix = (value: unknown, path: string): Read<Fix> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    return {
      description: yield* nonEmptyString(json["description"], `${path}.description`),
      lines: yield* arrayOf(json["lines"], `${path}.lines`, readFixLine)
    }
  })

const readFinding = (manifest: Manifest, criterion: ManifestCriterion, value: unknown, path: string): Read<FindingDraft> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const location = yield* locationOf(manifest, json["file"], path)
    yield* positiveInteger(json["startLine"], `${path}.startLine`)
    const fix = yield* optional(json["fix"], (v) => readFix(v, `${path}.fix`))

    return {
      ruleId: criterion.id,
      level: (yield* optional(json["level"], (v) => oneOf(v, ["error", "warning", "note"], `${path}.level`))) ?? "warning",
      message: yield* nonEmptyString(json["message"], `${path}.message`),
      location,
      region: yield* readRegion(json, path),
      ...(fix === undefined ? {} : { fix }),
      source: `${criterion.findings}: ${path}`
    }
  })

const readLine = (manifest: Manifest, criterion: ManifestCriterion, line: string, path: string): Read<FindingDraft> =>
  Result.flatMap(parseJson(line, path), (value) => readFinding(manifest, criterion, value, path))

export const parseFindings = (manifest: Manifest, criterion: ManifestCriterion, text: string): FindingsResult => {
  const lines = text.split("\n").flatMap((line, at) => (line.trim() === "" ? [] : [readLine(manifest, criterion, line, `${at + 1}行目`)]))

  const [findings, errors] = Arr.separate(lines)

  return errors.length > 0 ? { ok: false, errors } : { ok: true, findings }
}

export const outsideChangedLines = (changed: ChangedLines, finding: FindingDraft): ReadonlyArray<string> => {
  const { path } = finding.location
  const lines = changed.get(path)

  if (lines === undefined) {
    return [`${finding.source}: ${path}には変更された行がありません。差分のレビューでは、指摘を変更された行に付けます`]
  }

  const outside = linesOutside(lineSpan(finding.region), lines)

  return outside.length === 0
    ? []
    : [
        `${finding.source}: ${path}の${describeRanges(outside)}行目は変更された行ではありません。${path}で変更された行は${describeLines(lines)}行目です`
      ]
}

export const outsideSnapshot = (finding: FindingDraft, contents: string): ReadonlyArray<string> =>
  offsetsOf(contents, finding.region) === undefined
    ? [
        `${finding.source}: ${finding.location.path}に、指摘の位置(${describeRanges([lineSpan(finding.region)])}行目)がありません。行と列は、ファイルの行数と各行の長さの中に収めてください`
      ]
    : []
