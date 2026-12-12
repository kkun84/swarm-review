import type { Region } from "./review-run.ts"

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

export interface FittedRange {
  readonly range: EditorRange
  readonly outOfRange: boolean
}

export const fitRange = (range: EditorRange, lineLengths: ReadonlyArray<number>): FittedRange => {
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
