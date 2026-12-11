/**
 * 実行ID。UTCの開始時刻と16進4桁の乱数を`-`でつなぐ(例: `20261211T081300Z-3fa9`)。
 *
 * 名前の順が時刻の順になる。同じ秒に2つ始めても乱数で区別する。
 */

const pad = (value: number, width: number): string => String(value).padStart(width, "0")

/** `random`は0以上65536未満の整数。 */
export const runId = (time: Date, random: number): string =>
  `${pad(time.getUTCFullYear(), 4)}${pad(time.getUTCMonth() + 1, 2)}${pad(time.getUTCDate(), 2)}T` +
  `${pad(time.getUTCHours(), 2)}${pad(time.getUTCMinutes(), 2)}${pad(time.getUTCSeconds(), 2)}Z-` +
  random.toString(16).padStart(4, "0")

const RUN_ID = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{4}$/u

/** 実行IDの開始時刻。実行IDの形でなければ`undefined`。 */
export const runIdTime = (id: string): Date | undefined => {
  return RUN_ID.test(id) ? new Date(id.replace(RUN_ID, "$1-$2-$3T$4:$5:$6Z")) : undefined
}

/** UUID v4。`bytes`は16バイトの乱数。 */
export const uuidFromBytes = (bytes: ReadonlyArray<number>): string => {
  const hex = bytes.map((byte, at) => {
    const value = at === 6 ? (byte & 0x0f) | 0x40 : at === 8 ? (byte & 0x3f) | 0x80 : byte
    return value.toString(16).padStart(2, "0")
  })
  return [hex.slice(0, 4), hex.slice(4, 6), hex.slice(6, 8), hex.slice(8, 10), hex.slice(10, 16)].map((part) => part.join("")).join("-")
}
