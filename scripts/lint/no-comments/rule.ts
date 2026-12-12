import { extname } from "node:path"
import { parseSync } from "oxc-parser"
import type { LocatedFinding } from "../shared/files.ts"
import { lineColumnAt } from "../shared/text.ts"

const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])

export const isScriptFile = (path: string): boolean => SCRIPT_EXTENSIONS.has(extname(path).toLowerCase())

const at = (source: string, index: number, message: string): LocatedFinding => ({ ...lineColumnAt(source, index), message })

const isShebang = (source: string, start: number): boolean => start === 0 && source.startsWith("#!")

export const findComments = (fileName: string, source: string): ReadonlyArray<LocatedFinding> => {
  const { comments, errors } = parseSync(fileName, source)
  const parseFailures = errors.map((error) => at(source, error.labels[0]?.start ?? 0, `cannot parse: ${error.message}`))

  const commentFindings = comments
    .filter((comment) => !isShebang(source, comment.start))
    .map((comment) => at(source, comment.start, `comment is not allowed: ${source.slice(comment.start, comment.end).split("\n")[0] ?? ""}`))

  return [...parseFailures, ...commentFindings]
}
