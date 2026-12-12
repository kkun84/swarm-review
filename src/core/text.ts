export const isBinary = (bytes: Uint8Array): boolean => bytes.includes(0)

export const decodeText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
