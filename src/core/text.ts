import { Result } from "effect"

export const isBinary = (bytes: Uint8Array): boolean => bytes.includes(0)

export const NOT_UTF8 = "UTF-8として読めないバイト列があります"

export const decodeText = (bytes: Uint8Array): Result.Result<string, string> =>
  Result.try({ try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes), catch: () => NOT_UTF8 })

export const splitLines = (text: string): ReadonlyArray<string> => text.split(/\r\n|\r|\n/u)
