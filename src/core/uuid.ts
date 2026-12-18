export const UUID_BYTES = 16

const hex = (bytes: ReadonlyArray<number>): string => bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")

export const uuidFromBytes = (bytes: ReadonlyArray<number>): string => {
  const marked = bytes.map((byte, at) => {
    if (at === 6) return (byte & 0x0f) | 0x40

    return at === 8 ? (byte & 0x3f) | 0x80 : byte & 0xff
  })

  return [
    hex(marked.slice(0, 4)),
    hex(marked.slice(4, 6)),
    hex(marked.slice(6, 8)),
    hex(marked.slice(8, 10)),
    hex(marked.slice(10, 16))
  ].join("-")
}

export const uuidsFromBytes = (bytes: ReadonlyArray<number>, count: number): ReadonlyArray<string> =>
  Array.from({ length: count }, (_, at) => uuidFromBytes(bytes.slice(at * UUID_BYTES, (at + 1) * UUID_BYTES)))

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

export const GUID_EXPECTED = "小文字の16進数のUUID(8-4-4-4-12の形)ではありません"

export const UUID_V4_EXPECTED = "小文字の16進数のUUID v4(8-4-4-4-12の形で、3つ目の区切りが4で始まるもの)ではありません"

export const isGuid = (text: string): boolean => GUID.test(text)

export const isUuidV4 = (text: string): boolean => UUID_V4.test(text)
