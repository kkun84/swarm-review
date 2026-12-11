export const lineColumnAt = (input: string, index: number): { readonly line: number; readonly column: number } => {
  const before = input.slice(0, index).split("\n")
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 }
}
