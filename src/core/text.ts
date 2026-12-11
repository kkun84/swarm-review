/**
 * スナップショットの文字コード。
 */

/** NULを含むファイルはバイナリとみなし、レビューの対象にしない。 */
export const isBinary = (bytes: Uint8Array): boolean => bytes.includes(0)

export const isUtf8 = (bytes: Uint8Array): boolean => {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/** 文字コードの名前が`TextDecoder`で使えるか。 */
export const isKnownEncoding = (encoding: string): boolean => {
  try {
    return new TextDecoder(encoding).encoding !== ""
  } catch {
    return false
  }
}

/** スナップショットを文字列にする。先頭のBOMは`TextDecoder`が除く。 */
export const decodeText = (bytes: Uint8Array, encoding: string): string => new TextDecoder(encoding).decode(bytes)

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((byte, at) => byte === right[at])
