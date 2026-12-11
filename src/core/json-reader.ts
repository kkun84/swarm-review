import { Result } from "effect"

export type JsonObject = Readonly<Record<string, unknown>>

export type Read<A> = Result.Result<A, string>

export const fail = (path: string, expected: string): Read<never> => Result.fail(`${path}: ${expected}`)

const accept = <A>(valid: boolean, value: A, path: string, expected: string): Read<A> =>
  valid ? Result.succeed(value) : fail(path, expected)

export const parseJson = (text: string, path: string): Read<unknown> => {
  try {
    return Result.succeed(JSON.parse(text) as unknown)
  } catch (error) {
    return fail(path, `JSONとして読めません(${String(error)})`)
  }
}

export const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value)

export const object = (value: unknown, path: string): Read<JsonObject> =>
  isObject(value) ? Result.succeed(value) : fail(path, "オブジェクトではありません")

export const array = (value: unknown, path: string): Read<ReadonlyArray<unknown>> =>
  Array.isArray(value) ? Result.succeed(value) : fail(path, "配列ではありません")

export const string = (value: unknown, path: string): Read<string> =>
  typeof value === "string" ? Result.succeed(value) : fail(path, "文字列ではありません")

export const nonEmptyString = (value: unknown, path: string): Read<string> =>
  Result.flatMap(string(value, path), (text) => accept(text !== "", text, path, "空の文字列です"))

export const boolean = (value: unknown, path: string): Read<boolean> =>
  typeof value === "boolean" ? Result.succeed(value) : fail(path, "真偽値ではありません")

const isInteger = (value: unknown, minimum: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= minimum

export const positiveInteger = (value: unknown, path: string): Read<number> =>
  isInteger(value, 1) ? Result.succeed(value) : fail(path, "1以上の整数ではありません")

export const index = (value: unknown, path: string): Read<number> =>
  isInteger(value, 0) ? Result.succeed(value) : fail(path, "0以上の整数ではありません")

export const optional = <A>(value: unknown, read: (value: unknown) => Read<A>): Read<A | undefined> =>
  value === undefined ? Result.succeed(value) : read(value)

export const oneOf = <const A extends string>(value: unknown, choices: ReadonlyArray<A>, path: string): Read<A> => {
  const isChoice = (candidate: unknown): candidate is A => choices.some((choice) => choice === candidate)
  return isChoice(value) ? Result.succeed(value) : fail(path, `${choices.join("、")}のどれでもありません`)
}

const each = <A>(values: ReadonlyArray<unknown>, read: (value: unknown, at: number) => Read<A>): Read<ReadonlyArray<A>> =>
  Result.all(values.map((value, at) => read(value, at)))

export const arrayOf = <A>(value: unknown, path: string, read: (value: unknown, path: string) => Read<A>): Read<ReadonlyArray<A>> =>
  Result.flatMap(array(value, path), (items) => each(items, (item, at) => read(item, `${path}[${at}]`)))
