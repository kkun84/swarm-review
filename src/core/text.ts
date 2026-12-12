export const isBinary = (bytes: Uint8Array): boolean => bytes.includes(0)

export const decodeText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((byte, at) => byte === right[at])
