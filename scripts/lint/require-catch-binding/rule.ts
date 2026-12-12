import { parseSync, Visitor } from "oxc-parser"
import type { LocatedFinding } from "../shared/files.ts"
import { lineColumnAt } from "../shared/text.ts"

const at = (source: string, index: number, message: string): LocatedFinding => ({ ...lineColumnAt(source, index), message })

export const findUnboundCatches = (fileName: string, source: string): ReadonlyArray<LocatedFinding> => {
  const { program, errors } = parseSync(fileName, source)
  const unbound: Array<number> = []
  new Visitor({
    CatchClause: (node) => {
      if (node.param === null) {
        unbound.push(node.start)
      }
    }
  }).visit(program)

  return [
    ...errors.map((error) => at(source, error.labels[0]?.start ?? 0, `cannot parse: ${error.message}`)),
    ...unbound.map((start) => at(source, start, "catch does not bind the caught error"))
  ]
}
