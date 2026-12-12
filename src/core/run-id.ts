const pad = (value: number, width: number): string => String(value).padStart(width, "0")

export const runId = (time: Date, random: number): string =>
  `${pad(time.getUTCFullYear(), 4)}${pad(time.getUTCMonth() + 1, 2)}${pad(time.getUTCDate(), 2)}T` +
  `${pad(time.getUTCHours(), 2)}${pad(time.getUTCMinutes(), 2)}${pad(time.getUTCSeconds(), 2)}Z-` +
  random.toString(16).padStart(4, "0")

const RUN_ID = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{4}$/u

export const runIdTime = (id: string): Date | undefined => {
  if (!RUN_ID.test(id)) {
    return undefined
  }

  const time = new Date(id.replace(RUN_ID, "$1-$2-$3T$4:$5:$6Z"))

  return Number.isNaN(time.getTime()) || runId(time, 0).slice(0, 16) !== id.slice(0, 16) ? undefined : time
}

const versioned = (byte: number, at: number): number => {
  if (at === 6) return (byte & 0x0f) | 0x40

  if (at === 8) return (byte & 0x3f) | 0x80

  return byte
}

export const uuidFromBytes = (bytes: ReadonlyArray<number>): string => {
  const hex = bytes.map((byte, at) => versioned(byte, at).toString(16).padStart(2, "0"))

  return [hex.slice(0, 4), hex.slice(4, 6), hex.slice(6, 8), hex.slice(8, 10), hex.slice(10, 16)].map((part) => part.join("")).join("-")
}
