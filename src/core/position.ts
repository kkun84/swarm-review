/**
 * SARIFの`region`(1始まり、終端の列は範囲の外)と、エディタの範囲(0始まり)の変換。
 *
 * 列の単位はどちらもUTF-16のコード単位で、VS Codeの`Position.character`と同じ。
 */
import type { Region } from "./review-run.ts"

/** 0始まりの範囲。`endCharacter`が無ければ、終了行の末尾まで。 */
export interface EditorRange {
  readonly startLine: number
  readonly startCharacter: number
  readonly endLine: number
  readonly endCharacter: number | undefined
}

export const regionToRange = (region: Region): EditorRange => ({
  startLine: region.startLine - 1,
  startCharacter: (region.startColumn ?? 1) - 1,
  endLine: (region.endLine ?? region.startLine) - 1,
  endCharacter: region.endColumn === undefined ? undefined : region.endColumn - 1
})

export const rangeToRegion = (range: EditorRange): Region => ({
  startLine: range.startLine + 1,
  ...(range.startCharacter === 0 && range.endCharacter === undefined ? {} : { startColumn: range.startCharacter + 1 }),
  ...(range.endLine === range.startLine ? {} : { endLine: range.endLine + 1 }),
  ...(range.endCharacter === undefined ? {} : { endColumn: range.endCharacter + 1 })
})

/**
 * 範囲を文書の行に収める。LLMが書いた位置は文書の外を指すことがあるので、
 * 外れた指摘は文書の先頭行に置き、外れたことを返す。
 */
export const fitRange = (
  range: EditorRange,
  lineLengths: ReadonlyArray<number>
): { readonly range: EditorRange; readonly outOfRange: boolean } => {
  const lastLine = lineLengths.length - 1
  if (range.startLine > lastLine || range.endLine > lastLine) {
    return { range: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: undefined }, outOfRange: true }
  }
  const clamp = (line: number, character: number): number => Math.min(character, lineLengths[line] ?? 0)
  return {
    range: {
      startLine: range.startLine,
      startCharacter: clamp(range.startLine, range.startCharacter),
      endLine: range.endLine,
      endCharacter: range.endCharacter === undefined ? undefined : clamp(range.endLine, range.endCharacter)
    },
    outOfRange: false
  }
}
