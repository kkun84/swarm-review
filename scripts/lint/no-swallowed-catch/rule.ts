import { parseSync, Visitor } from "oxc-parser"
import type { LocatedFinding } from "../shared/files.ts"
import { lineColumnAt } from "../shared/text.ts"

interface Span {
  readonly start: number
  readonly end: number
}

interface Reference extends Span {
  readonly name: string
}

interface Catch extends Span {
  readonly name: string | undefined
}

const at = (source: string, index: number, message: string): LocatedFinding => ({ ...lineColumnAt(source, index), message })

const usesName = (references: ReadonlyArray<Reference>, clause: Catch): boolean =>
  references.some((reference) => reference.name === clause.name && reference.start >= clause.start && reference.end <= clause.end)

export const findSwallowedCatches = (fileName: string, source: string): ReadonlyArray<LocatedFinding> => {
  const { program, errors } = parseSync(fileName, source)
  const references: Array<Reference> = []
  const catches: Array<Catch & { readonly at: number }> = []
  new Visitor({
    Identifier: (node) => {
      references.push({ name: node.name, start: node.start, end: node.end })
    },
    CatchClause: (node) => {
      catches.push({
        at: node.start,
        start: node.body.start,
        end: node.body.end,
        name: node.param?.type === "Identifier" ? node.param.name : undefined
      })
    }
  }).visit(program)
  return [
    ...errors.map((error) => at(source, error.labels[0]?.start ?? 0, `cannot parse: ${error.message}`)),
    ...catches
      .filter((clause) => clause.name === undefined || !usesName(references, clause))
      .map((clause) => at(source, clause.at, "catch does not use the caught error"))
  ]
}
