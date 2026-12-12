import { Result } from "effect"

export const isBinary = (bytes: Uint8Array): boolean => bytes.includes(0)

export const canDecode = (bytes: Uint8Array, encoding: string): boolean =>
  Result.isSuccess(Result.try(() => new TextDecoder(encoding, { fatal: true }).decode(bytes)))

export const isKnownEncoding = (encoding: string): boolean => canDecode(new Uint8Array(0), encoding)

export const isUtf8 = (bytes: Uint8Array): boolean => canDecode(bytes, "utf-8")

export const decodeText = (bytes: Uint8Array, encoding: string): string => new TextDecoder(encoding).decode(bytes)

export type TextProblem = "binary" | "undecodable"

export const textEncoding = (bytes: Uint8Array, encoding?: string): Result.Result<string, TextProblem> => {
  if (isBinary(bytes)) return Result.fail("binary")

  if (isUtf8(bytes)) return Result.succeed("utf-8")

  return encoding !== undefined && canDecode(bytes, encoding) ? Result.succeed(encoding) : Result.fail("undecodable")
}
