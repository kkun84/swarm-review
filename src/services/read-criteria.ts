import { Effect, Result } from "effect"
import { parse } from "yaml"
import { conflictingCriteria, criterionId, findingsFileName, isCriteriaFile } from "../core/criteria.ts"
import { readFrontMatter, splitFrontMatter, type CriterionFile } from "../core/front-matter.ts"
import { CRITERIA_DIR, FINDINGS_DIR, type ManifestCriterion } from "../core/manifest.ts"
import { joinPath } from "../core/paths.ts"
import { decodeText } from "../core/text.ts"
import { InvalidCriteria, InvalidManifest, NoCriteria } from "./errors.ts"
import { FileStore } from "./ports.ts"
import { walk } from "./walk.ts"

export const parseCriterionFile = (text: string, file: string): Result.Result<CriterionFile, ReadonlyArray<string>> => {
  const { frontMatter, body } = splitFrontMatter(text)

  if (frontMatter === undefined) {
    return Result.fail([`${file}: 先頭にYAMLのフロントマターがありません。shortDescriptionとfullDescriptionを書いてください`])
  }

  const read = Result.try({
    try: () => readFrontMatter(parse(frontMatter), file),
    catch: (error) => [`${file}: フロントマターをYAMLとして読めません(${String(error)})`]
  })

  return Result.map(
    Result.flatMap(read, (result) => result),
    (meta) => ({ ...meta, body })
  )
}

const decodeCriterionFile = (bytes: Uint8Array, file: string): Result.Result<CriterionFile, ReadonlyArray<string>> =>
  Result.flatMap(
    Result.mapError(decodeText(bytes), (reason) => [`${file}: ${reason}`]),
    (text) => parseCriterionFile(text, file)
  )

export const readCriteria = Effect.fn("readCriteria")(function* (folder: string) {
  const store = yield* FileStore
  const paths = (yield* walk(folder)).filter((path) => isCriteriaFile(path))

  if (paths.length === 0) {
    return yield* new NoCriteria({ folder })
  }

  const files = yield* Effect.forEach(paths, (path) => store.read(joinPath(folder, path)).pipe(Effect.map((bytes) => ({ path, bytes }))))

  const parsed = files.map(({ path, bytes }) => {
    const id = criterionId(path)

    return { path, bytes, id, result: decodeCriterionFile(bytes, joinPath(folder, path)) }
  })

  const conflicts = conflictingCriteria(parsed.map(({ id }) => id)).map(
    (id) => `${joinPath(folder, id)}: 指摘ファイルの名前が重なる観点があります。観点ファイルの名前を変えてください`
  )

  const errors = [...conflicts, ...parsed.flatMap(({ result }) => (Result.isFailure(result) ? result.failure : []))]

  if (errors.length > 0) {
    return yield* new InvalidCriteria({ errors })
  }

  return parsed.flatMap(({ path, bytes, id, result }) =>
    Result.isSuccess(result)
      ? [
          {
            bytes,
            criterion: {
              id,
              shortDescription: result.success.shortDescription,
              snapshot: joinPath(CRITERIA_DIR, path),
              findings: joinPath(FINDINGS_DIR, findingsFileName(id))
            } satisfies ManifestCriterion
          }
        ]
      : []
  )
})

export const readCriterionDocuments = Effect.fn("readCriterionDocuments")(function* (
  workDirectory: string,
  criteria: ReadonlyArray<ManifestCriterion>
) {
  const store = yield* FileStore

  return yield* Effect.forEach(criteria, (criterion) =>
    store.read(joinPath(workDirectory, criterion.snapshot)).pipe(
      Effect.flatMap((bytes) =>
        Result.match(decodeCriterionFile(bytes, criterion.snapshot), {
          onSuccess: ({ body, ...meta }) =>
            Effect.succeed({ rule: { id: criterion.id, ...meta }, document: { ruleId: criterion.id, body } }),
          onFailure: (reasons) => Effect.fail(new InvalidManifest({ workDirectory, detail: reasons.join("\n") }))
        })
      )
    )
  )
})
