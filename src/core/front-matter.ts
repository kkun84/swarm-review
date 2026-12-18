import { Result } from "effect"
import { isObject, nonEmptyString, optional, string, type Read } from "./json-reader.ts"
import { isHttpUri, ruleLabel, type Criterion } from "./review-run.ts"

const FRONT_MATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/u

export const splitFrontMatter = (markdown: string): { readonly frontMatter: string | undefined; readonly body: string } => {
  const found = FRONT_MATTER.exec(markdown)

  return found === null
    ? { frontMatter: undefined, body: markdown }
    : { frontMatter: found[1] ?? "", body: markdown.slice(found[0].length) }
}

const DESCRIPTION_LIMIT = 1024

const FRONT_MATTER_KEYS = ["shortDescription", "fullDescription", "helpUri"]

const description = (value: unknown, path: string): Read<string> =>
  Result.flatMap(nonEmptyString(value, path), (text) =>
    text.length <= DESCRIPTION_LIMIT ? Result.succeed(text) : Result.fail(`${path}: ${DESCRIPTION_LIMIT}文字を超えています`)
  )

const httpUri = (value: unknown, path: string): Read<string> =>
  Result.flatMap(string(value, path), (text) =>
    isHttpUri(text) ? Result.succeed(text) : Result.fail(`${path}: httpかhttpsのURIではありません(${text})`)
  )

const failures = (results: ReadonlyArray<Read<unknown>>): ReadonlyArray<string> =>
  results.flatMap((result) => (Result.isFailure(result) ? [result.failure] : []))

interface FrontMatter {
  readonly shortDescription: string
  readonly fullDescription: string
  readonly helpUri?: string
}

export interface CriterionFile extends FrontMatter {
  readonly body: string
}

export const readFrontMatter = (value: unknown, file: string): Result.Result<FrontMatter, ReadonlyArray<string>> => {
  if (!isObject(value)) {
    return Result.fail([`${file}: フロントマターがYAMLのマッピングではありません`])
  }

  const unknownKeys = Object.keys(value).filter((key) => !FRONT_MATTER_KEYS.includes(key))
  const shortDescription = description(value["shortDescription"], `${file}: shortDescription`)
  const fullDescription = description(value["fullDescription"], `${file}: fullDescription`)
  const helpUri = optional(value["helpUri"], (uri) => httpUri(uri, `${file}: helpUri`))

  if (unknownKeys.length === 0 && Result.isSuccess(shortDescription) && Result.isSuccess(fullDescription) && Result.isSuccess(helpUri)) {
    return Result.succeed({
      shortDescription: shortDescription.success,
      fullDescription: fullDescription.success,
      ...(helpUri.success === undefined ? {} : { helpUri: helpUri.success })
    })
  }

  return Result.fail([
    ...unknownKeys.map((key) => `${file}: ${key}: 書ける項目は${FRONT_MATTER_KEYS.join("、")}だけです`),
    ...failures([shortDescription, fullDescription, helpUri])
  ])
}

export const criterionFileText = ({ shortDescription, fullDescription, helpUri, body }: CriterionFile): string =>
  [
    "---",
    `shortDescription: ${JSON.stringify(shortDescription)}`,
    `fullDescription: ${JSON.stringify(fullDescription)}`,
    ...(helpUri === undefined ? [] : [`helpUri: ${JSON.stringify(helpUri)}`]),
    "---",
    body
  ].join("\n")

export const criterionFileOf = ({ rule, document }: Criterion): CriterionFile => ({
  shortDescription: ruleLabel(rule),
  fullDescription: rule.fullDescription ?? ruleLabel(rule),
  ...(rule.helpUri === undefined ? {} : { helpUri: rule.helpUri }),
  body: document.body
})
