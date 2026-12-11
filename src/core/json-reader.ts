/**
 * 外から来たJSONを、場所の分かるエラーで読むための小さな道具。
 *
 * 読めない値は`JsonError`を投げる。呼ぶ側は最上位で1回だけ捕まえて、
 * エラーの文言を利用者に見せる。
 */

export class JsonError extends Error {
  override readonly name = "JsonError"
}

export type JsonObject = Readonly<Record<string, unknown>>

const fail = (path: string, expected: string): never => {
  throw new JsonError(`${path}: ${expected}`)
}

export const parseJson = (text: string, path: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    return fail(path, `JSONとして読めません(${String(error)})`)
  }
}

/** 配列でないオブジェクトか。 */
export const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value)

export const object = (value: unknown, path: string): JsonObject => (isObject(value) ? value : fail(path, "オブジェクトではありません"))

export const array = (value: unknown, path: string): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value : fail(path, "配列ではありません")

export const string = (value: unknown, path: string): string => (typeof value === "string" ? value : fail(path, "文字列ではありません"))

export const nonEmptyString = (value: unknown, path: string): string => {
  const text = string(value, path)
  return text === "" ? fail(path, "空の文字列です") : text
}

export const boolean = (value: unknown, path: string): boolean => (typeof value === "boolean" ? value : fail(path, "真偽値ではありません"))

/** 1以上の整数。 */
export const positiveInteger = (value: unknown, path: string): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fail(path, "1以上の整数ではありません")

/** 0以上の整数。 */
export const index = (value: unknown, path: string): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fail(path, "0以上の整数ではありません")

export const optional = <A>(value: unknown, read: (value: unknown) => A): A | undefined => (value === undefined ? undefined : read(value))

export const oneOf = <const A extends string>(value: unknown, choices: ReadonlyArray<A>, path: string): A => {
  const isChoice = (candidate: unknown): candidate is A => choices.some((choice) => choice === candidate)
  return isChoice(value) ? value : fail(path, `${choices.join("、")}のどれでもありません`)
}

export { fail }
