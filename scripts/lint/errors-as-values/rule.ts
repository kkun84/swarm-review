import { parseSync, Visitor } from "oxc-parser"
import type { LocatedFinding } from "../shared/files.ts"
import { lineColumnAt } from "../shared/text.ts"

const at = (source: string, index: number, message: string): LocatedFinding => ({ ...lineColumnAt(source, index), message })

export const findThrows = (fileName: string, source: string): ReadonlyArray<LocatedFinding> => {
  const { program, errors } = parseSync(fileName, source)
  const findings: Array<LocatedFinding> = errors.map((error) => at(source, error.labels[0]?.start ?? 0, `cannot parse: ${error.message}`))
  new Visitor({
    ThrowStatement: (node) => {
      findings.push(at(source, node.start, "throw is not allowed"))
    },
    TryStatement: (node) => {
      findings.push(at(source, node.start, "try is not allowed"))
    }
  }).visit(program)

  return findings
}
