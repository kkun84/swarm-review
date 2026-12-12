export interface LineColumn {
  readonly line: number
  readonly column: number
}

export const lineColumnAt = (input: string, index: number): LineColumn => {
  const before = input.slice(0, index).split("\n")

  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 }
}
