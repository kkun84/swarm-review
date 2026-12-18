import { Array as Arr, Result } from "effect"
import { arrayOf, fail, index, object, optional, parseJson, positiveInteger, string, type JsonObject, type Read } from "./json-reader.ts"
import { describeRanges, linesOutside } from "./line-range.ts"
import { lineSpan, ruleLabel, type Finding, type ReviewRun, type Rule } from "./review-run.ts"

interface ReviewBoardDiff {
  readonly revision: number
  readonly basedir: string
}

export interface ReviewBoardFile {
  readonly id: number
  readonly destFile: string
}

interface Page<A> {
  readonly items: ReadonlyArray<A>
  readonly total: number
}

export interface PatchedRow {
  readonly row: number
  readonly line: number
  readonly html: string
}

interface CommentTarget {
  readonly fileId: number
  readonly path: string
  readonly contents: string
  readonly findings: ReadonlyArray<Finding>
}

export interface DiffComment {
  readonly fileId: number
  readonly firstLine: number
  readonly numLines: number
  readonly text: string
  readonly issueOpened: boolean
}

type Planned<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly errors: ReadonlyArray<string> }

const ROW_NUMBER = 0
const PATCHED_LINE = 4
const PATCHED_HTML = 5

const readText = (text: string, path: string): Read<JsonObject> => Result.flatMap(parseJson(text, path), (value) => object(value, path))

export const readPage = <A>(text: string, key: string, read: (value: unknown, path: string) => Read<A>): Read<Page<A>> =>
  Result.gen(function* () {
    const json = yield* readText(text, "応答")

    return { items: yield* arrayOf(json[key], key, read), total: yield* index(json["total_results"], "total_results") }
  })

export const readDiff = (value: unknown, path: string): Read<ReviewBoardDiff> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const basedir = json["basedir"] === null ? undefined : json["basedir"]

    return {
      revision: yield* positiveInteger(json["revision"], `${path}.revision`),
      basedir: (yield* optional(basedir, (v) => string(v, `${path}.basedir`))) ?? ""
    }
  })

export const readFile = (value: unknown, path: string): Read<ReviewBoardFile> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    return {
      id: yield* positiveInteger(json["id"], `${path}.id`),
      destFile: yield* string(json["dest_file"], `${path}.dest_file`)
    }
  })

const readRow = (value: unknown, path: string): Read<PatchedRow | null> =>
  Result.gen(function* () {
    const cells = yield* arrayOf(value, path, (cell) => Result.succeed(cell))
    const row = yield* positiveInteger(cells[ROW_NUMBER], `${path}[${ROW_NUMBER}]`)
    const line = cells[PATCHED_LINE]

    if (line === "") return null

    return {
      row,
      line: yield* positiveInteger(line, `${path}[${PATCHED_LINE}]`),
      html: yield* string(cells[PATCHED_HTML], `${path}[${PATCHED_HTML}]`)
    }
  })

const readChunk = (value: unknown, path: string): Read<ReadonlyArray<PatchedRow>> =>
  Result.flatMap(object(value, path), (json) =>
    Result.map(arrayOf(json["lines"], `${path}.lines`, readRow), (rows) => rows.filter((row) => row !== null))
  )

export const readPatchedRows = (text: string): Read<ReadonlyArray<PatchedRow>> =>
  Result.gen(function* () {
    const data = yield* object((yield* readText(text, "応答"))["diff_data"], "diff_data")

    return (yield* arrayOf(data["chunks"], "diff_data.chunks", readChunk)).flat()
  })

export const readCreatedReview = (text: string): Read<number> =>
  Result.gen(function* () {
    const review = yield* object((yield* readText(text, "応答"))["review"], "review")

    return yield* positiveInteger(review["id"], "review.id")
  })

export const readFailure = (text: string): string | undefined =>
  Result.getOrUndefined(
    Result.gen(function* () {
      const failure = yield* object((yield* readText(text, "応答"))["err"], "err")

      return yield* string(failure["msg"], "err.msg")
    })
  )

const trimSlashes = (path: string): string => path.replaceAll(/^\/+|\/+$/gu, "")

const relativePathOf = (file: ReviewBoardFile, basedir: string): string | undefined => {
  const dest = trimSlashes(file.destFile)
  const base = trimSlashes(basedir)

  if (base === "") return dest

  return dest.startsWith(`${base}/`) ? dest.slice(base.length + 1) : undefined
}

const placeFinding = (
  run: ReviewRun,
  diff: ReviewBoardDiff,
  byPath: ReadonlyMap<string, number>,
  finding: Finding
): Read<CommentTarget> => {
  const artifact = run.artifacts[finding.artifactIndex]

  if (artifact?.side !== "after") {
    return fail(`artifacts[${finding.artifactIndex}]`, "指摘が変更後のファイルに付いていません")
  }

  const fileId = byPath.get(artifact.path)

  return fileId === undefined
    ? fail(
        artifact.path,
        `Review Boardのレビュー依頼の差分(リビジョン${diff.revision})にありません。差分にあるファイル: ${[...byPath.keys()].join(", ")}`
      )
    : Result.succeed({ fileId, path: artifact.path, contents: artifact.contents, findings: [finding] })
}

const merge = (targets: ReadonlyArray<CommentTarget>): ReadonlyArray<CommentTarget> =>
  Object.values(Arr.groupBy(targets, (target) => String(target.fileId))).map((group) => {
    const { fileId, path, contents } = Arr.headNonEmpty(group)

    return { fileId, path, contents, findings: group.flatMap((target) => target.findings) }
  })

export const commentTargets = (
  run: ReviewRun,
  diff: ReviewBoardDiff,
  files: ReadonlyArray<ReviewBoardFile>
): Planned<ReadonlyArray<CommentTarget>> => {
  if (run.kind !== "diff") {
    return { ok: false, errors: ["差分のレビュー結果ではありません。Review Boardには差分のレビュー結果だけを投稿できます"] }
  }

  const byPath = new Map(
    files.flatMap((file) => {
      const path = relativePathOf(file, diff.basedir)

      return path === undefined ? [] : [[path, file.id] as const]
    })
  )

  const [targets, errors] = Arr.separate(run.findings.map((finding) => placeFinding(run, diff, byPath, finding)))

  return errors.length > 0 ? { ok: false, errors: Arr.dedupe(errors) } : { ok: true, value: merge(targets) }
}

const HTML_ENTITIES: ReadonlyArray<readonly [string, string]> = [
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#x27;", "'"],
  ["&#39;", "'"],
  ["&amp;", "&"]
]

const unescapeHtml = (html: string): string => HTML_ENTITIES.reduce((text, [entity, char]) => text.replaceAll(entity, char), html)

const snapshotLines = (contents: string): ReadonlyArray<string> => contents.split(/\r?\n/u)

const commentText = (finding: Finding, rules: ReadonlyArray<Rule>): string => {
  const rule = rules.find((candidate) => candidate.id === finding.ruleId)

  return `${finding.message}\n\n観点: ${rule === undefined ? finding.ruleId : ruleLabel(rule)}`
}

const commentFor = (
  target: CommentTarget,
  rows: ReadonlyArray<PatchedRow>,
  finding: Finding,
  rules: ReadonlyArray<Rule>
): Read<DiffComment> => {
  const range = lineSpan(finding.region)
  const found = rows.filter((row) => row.line >= range.startLine && row.line <= range.endLine)

  const missing = linesOutside(
    range,
    found.map((row) => row.line)
  )

  if (!Arr.isReadonlyArrayNonEmpty(found) || missing.length > 0) {
    return fail(target.path, `${describeRanges(missing)}行目が、Review Boardの差分にありません`)
  }

  const snapshot = snapshotLines(target.contents)
  const differing = found.filter((row) => unescapeHtml(row.html) !== snapshot[row.line - 1])

  if (differing.length > 0) {
    return fail(
      target.path,
      `${differing.map((row) => row.line).join(", ")}行目の内容が、Review Boardの差分と結果ファイルで違います。レビューした差分と同じ差分でレビュー依頼を作ってください`
    )
  }

  const first = Arr.headNonEmpty(found)

  return Result.succeed({
    fileId: target.fileId,
    firstLine: first.row,
    numLines: Arr.lastNonEmpty(found).row - first.row + 1,
    text: commentText(finding, rules),
    issueOpened: finding.level !== "note"
  })
}

export const commentsFor = (
  target: CommentTarget,
  rows: ReadonlyArray<PatchedRow>,
  rules: ReadonlyArray<Rule>
): Planned<ReadonlyArray<DiffComment>> => {
  const byLine = [...new Map(rows.map((row) => [row.line, row] as const)).values()].toSorted((left, right) => left.line - right.line)
  const [comments, errors] = Arr.separate(target.findings.map((finding) => commentFor(target, byLine, finding, rules)))

  return errors.length > 0 ? { ok: false, errors: Arr.dedupe(errors) } : { ok: true, value: comments }
}
