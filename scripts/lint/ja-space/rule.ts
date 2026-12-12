import { lineColumnAt } from "../shared/text.ts"

const JP_CLASS = "\\u3041-\\u3093\\u30A1-\\u30F6\\u30FC\\u4E00-\\u9FFF\\u3000-\\u303F\\uFF01-\\uFF5E"

const JP_CHAR = new RegExp(`^[${JP_CLASS}]$`)

const WORD_START = /^[A-Za-z0-9_]$/
const WORD_CHAR = /^[A-Za-z0-9._-]$/

const FILLER = "\u0000"
const ASCII_BACKTICK = "x"

export type MaskMode = "markdown" | "typescript" | "yaml" | "shell" | "html" | "plain"

export type Direction = "jp-to-ascii" | "ascii-to-jp"

export interface Violation {
  readonly index: number
  readonly line: number
  readonly column: number
  readonly direction: Direction
  readonly before: string
  readonly after: string
}

export interface JaSpaceOptions {
  readonly mode: MaskMode
}

const isJp = (ch: string | undefined): boolean => ch !== undefined && JP_CHAR.test(ch)

const isWordStart = (ch: string | undefined): boolean => ch !== undefined && WORD_START.test(ch)

const isWordChar = (ch: string | undefined): boolean => ch !== undefined && WORD_CHAR.test(ch)

const isDigit = (ch: string | undefined): boolean => ch !== undefined && /^[0-9]$/.test(ch)

const asciiWordEndsAt = (view: readonly string[], i: number): boolean => {
  if (i < 0 || !isWordChar(view[i])) {
    return false
  }

  let start = i

  while (start > 0 && isWordChar(view[start - 1])) {
    start -= 1
  }

  return isWordStart(view[start])
}

const buildView = (input: string, mode: MaskMode): string[] => {
  const chars = Array.from(input)
  const active = chars.map(() => true)
  const view = [...chars]

  applyModeMask(chars, active, view, mode)
  maskUrls(chars, active)
  applyModeAllowances(chars, active, mode)

  for (let i = 0; i < chars.length; i += 1) {
    if (active[i] !== true) {
      view[i] = FILLER
    }
  }

  return view
}

const applyModeMask = (chars: string[], active: boolean[], view: string[], mode: MaskMode): void => {
  if (mode === "markdown") {
    maskFrontMatter(chars, active)
    maskFencedCode(chars, active)
    maskIndentedCode(chars, active)
    maskInlineCode(chars, active, view)
  } else if (mode === "typescript") {
    maskCodeComments(chars, active)
  } else if (mode === "yaml") {
    maskYamlComments(chars, active)
  } else if (mode === "shell") {
    maskShellComments(chars, active)
  } else if (mode === "html") {
    maskHtml(chars, active)
  }
}

const applyModeAllowances = (chars: string[], active: boolean[], mode: MaskMode): void => {
  if (mode === "markdown") {
    maskLinkTailSpace(chars, active)
    maskIssueReferenceSpace(chars, active)
    maskOrderedListMarkerSpace(chars, active)

    return
  }

  maskIssueReferenceSpace(chars, active)
}

const lineEnd = (chars: readonly string[], from: number): number => {
  let i = from

  while (i < chars.length && chars[i] !== "\n") {
    i += 1
  }

  return i
}

const maskFrontMatter = (chars: string[], active: boolean[]): void => {
  const firstLineEnd = lineEnd(chars, 0)
  const firstLine = chars.slice(0, firstLineEnd).join("").trimEnd()

  if (firstLine !== "---") {
    return
  }

  for (let i = 0; i < firstLineEnd; i += 1) {
    active[i] = false
  }

  let lineStart = firstLineEnd + 1

  while (lineStart < chars.length) {
    const end = lineEnd(chars, lineStart)
    const text = chars.slice(lineStart, end).join("").trimEnd()

    for (let i = lineStart; i < end; i += 1) {
      active[i] = false
    }

    if (text === "---" || text === "...") {
      return
    }

    lineStart = end + 1
  }
}

interface LineRange {
  readonly start: number
  readonly end: number
  readonly text: string
}

const lines = (chars: readonly string[]): LineRange[] => {
  const result: LineRange[] = []
  let start = 0

  while (start <= chars.length) {
    const end = lineEnd(chars, start)
    result.push({ start, end, text: chars.slice(start, end).join("") })

    if (end >= chars.length) {
      break
    }

    start = end + 1
  }

  return result
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/

const maskFencedCode = (chars: string[], active: boolean[]): void => {
  let fenceChar: string | null = null
  let fenceLength = 0

  for (const line of lines(chars)) {
    if (fenceChar === null) {
      const match = FENCE.exec(line.text)

      if (match?.[1] !== undefined) {
        fenceChar = match[1][0] ?? null
        fenceLength = match[1].length

        for (let i = line.start; i < line.end; i += 1) {
          active[i] = false
        }
      }

      continue
    }

    for (let i = line.start; i < line.end; i += 1) {
      active[i] = false
    }

    const closing = new RegExp(`^ {0,3}${fenceChar}{${fenceLength},}\\s*$`)

    if (closing.test(line.text)) {
      fenceChar = null
      fenceLength = 0
    }
  }
}

const maskIndentedCode = (chars: string[], active: boolean[]): void => {
  const all = lines(chars)
  let inBlock = false
  let previousBlank = true

  for (const line of all) {
    const blank = line.text.trim() === ""
    const indented = /^ {4,}/.test(line.text) && line.text.trim() !== ""

    if (indented && (previousBlank || inBlock)) {
      for (let i = line.start; i < line.end; i += 1) {
        active[i] = false
      }

      inBlock = true
    } else if (!indented) {
      inBlock = false
    }

    previousBlank = blank
  }
}

const maskInlineCode = (chars: string[], active: boolean[], view: string[]): void => {
  let i = 0

  while (i < chars.length) {
    if (chars[i] !== "`" || active[i] !== true) {
      i += 1
      continue
    }

    let run = 0

    while (chars[i + run] === "`") {
      run += 1
    }

    const close = findBacktickRun(chars, active, i + run, run)

    if (close < 0) {
      i += run
      continue
    }

    for (let k = i; k < i + run; k += 1) {
      view[k] = ASCII_BACKTICK
    }

    for (let k = close; k < close + run; k += 1) {
      view[k] = ASCII_BACKTICK
    }

    for (let k = i + run; k < close; k += 1) {
      active[k] = false
    }

    i = close + run
  }
}

const findBacktickRun = (chars: readonly string[], active: readonly boolean[], from: number, length: number): number => {
  let i = from
  let lineBlank = false

  while (i < chars.length) {
    const ch = chars[i]

    if (ch === "\n") {
      if (lineBlank) {
        return -1
      }

      lineBlank = true
      i += 1
      continue
    }

    if (ch === "`" && active[i] === true) {
      const { next, matched } = consumeBacktickRun(chars, i, length)

      if (matched) {
        return i
      }

      lineBlank = false
      i = next
      continue
    }

    if (!isBlankLineChar(ch)) {
      lineBlank = false
    }

    i += 1
  }

  return -1
}

const isBlankLineChar = (ch: string | undefined): boolean => ch === " " || ch === "\t" || ch === "\r"

interface BacktickRun {
  readonly next: number
  readonly matched: boolean
}

const consumeBacktickRun = (chars: readonly string[], i: number, length: number): BacktickRun => {
  const run = backtickRunLength(chars, i)

  if (run === length) {
    return { next: i, matched: true }
  }

  return { next: i + run, matched: false }
}

const backtickRunLength = (chars: readonly string[], from: number): number => {
  let run = 0

  while (chars[from + run] === "`") {
    run += 1
  }

  return run
}

const URL_PATTERN = /\b(?:https?|ftp|mailto):[^\s<>"'`)\]]+/gi

const maskUrls = (chars: string[], active: boolean[]): void => {
  const text = chars.join("")

  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index

    for (let i = start; i < start + match[0].length; i += 1) {
      active[i] = false
    }
  }
}

const maskLinkTailSpace = (chars: string[], active: boolean[]): void => {
  for (let i = 0; i < chars.length - 1; i += 1) {
    if (chars[i] !== "]") {
      continue
    }

    const next = chars[i + 1]

    if (next === "(") {
      const close = matchParens(chars, i + 1)

      if (close >= 0 && chars[close + 1] === " ") {
        active[close + 1] = false
      }
    } else if (next === "[") {
      const close = chars.indexOf("]", i + 2)

      if (close >= 0 && chars[close + 1] === " ") {
        active[close + 1] = false
      }
    }
  }
}

const matchParens = (chars: readonly string[], open: number): number => {
  let depth = 0

  for (let i = open; i < chars.length; i += 1) {
    if (chars[i] === "(") {
      depth += 1
    } else if (chars[i] === ")") {
      depth -= 1

      if (depth === 0) {
        return i
      }
    }
  }

  return -1
}

const maskIssueReferenceSpace = (chars: string[], active: boolean[]): void => {
  for (let i = 0; i < chars.length; i += 1) {
    if (chars[i] !== "#") {
      continue
    }

    let j = i + 1

    while (j < chars.length && isDigit(chars[j])) {
      j += 1
    }

    if (j > i + 1 && chars[j] === " ") {
      active[j] = false
    }
  }
}

const maskOrderedListMarkerSpace = (chars: string[], active: boolean[]): void => {
  for (const line of lines(chars)) {
    const match = /^( *\d+\.) /.exec(line.text)

    if (match?.[1] !== undefined) {
      active[line.start + match[1].length] = false
    }
  }
}

const maskCodeComments = (chars: string[], active: boolean[]): void => {
  active.fill(false)
  let i = 0

  while (i < chars.length) {
    i = maskCodeToken(chars, active, i)
  }
}

const maskCodeToken = (chars: string[], active: boolean[], i: number): number => {
  const ch = chars[i]
  const next = chars[i + 1]

  if (ch === "/" && next === "/") {
    return maskLineComment(chars, active, i)
  }

  if (ch === "/" && next === "*") {
    return maskBlockComment(chars, active, i)
  }

  if (ch === "'" || ch === '"' || ch === "`") {
    return maskStringLiteral(chars, active, i, ch)
  }

  return i + 1
}

const maskLineComment = (chars: string[], active: boolean[], from: number): number => {
  let i = from

  while (i < chars.length && chars[i] !== "\n") {
    active[i] = true
    i += 1
  }

  return i
}

const maskBlockComment = (chars: string[], active: boolean[], from: number): number => {
  let i = from + 2
  active[from] = true
  active[from + 1] = true

  while (i < chars.length && !(chars[i] === "*" && chars[i + 1] === "/")) {
    active[i] = true
    i += 1
  }

  return markThrough(active, chars.length, i, 2)
}

const maskStringLiteral = (chars: string[], active: boolean[], from: number, quote: string): number => {
  if (quote === "`") {
    return maskTemplateLiteral(chars, active, from)
  }

  let i = from + 1

  while (i < chars.length) {
    if (chars[i] === "\\") {
      i += 2
      continue
    }

    if (chars[i] === quote) {
      return i + 1
    }

    i += 1
  }

  return i
}

const maskTemplateLiteral = (chars: string[], active: boolean[], from: number): number => {
  let i = from + 1

  while (i < chars.length) {
    const ch = chars[i]

    if (ch === "\\") {
      i += 2
      continue
    }

    if (ch === "`") {
      return i + 1
    }

    if (ch === "$" && chars[i + 1] === "{") {
      i = maskTemplateInterpolation(chars, active, i + 2)
      continue
    }

    i += 1
  }

  return i
}

const maskTemplateInterpolation = (chars: string[], active: boolean[], from: number): number => {
  let i = from
  let depth = 1

  while (i < chars.length) {
    const ch = chars[i]

    if (ch === "{") {
      depth += 1
      i += 1
      continue
    }

    if (ch === "}") {
      depth -= 1
      i += 1

      if (depth === 0) {
        return i
      }

      continue
    }

    i = maskCodeToken(chars, active, i)
  }

  return i
}

const markThrough = (active: boolean[], limit: number, from: number, count: number): number => {
  for (let k = from; k < Math.min(from + count, limit); k += 1) {
    active[k] = true
  }

  return Math.min(from + count, limit)
}

const maskYamlComments = (chars: string[], active: boolean[]): void => {
  maskHashComments(chars, active, false)
}

const maskShellComments = (chars: string[], active: boolean[]): void => {
  maskHashComments(chars, active, true)
}

const maskHashComments = (chars: string[], active: boolean[], backslash: boolean): void => {
  active.fill(false)

  for (const line of lines(chars)) {
    const start = findHashComment(chars, line, backslash)

    if (start >= 0) {
      for (let k = start; k < line.end; k += 1) {
        active[k] = true
      }
    }
  }
}

const findHashComment = (chars: readonly string[], line: LineRange, backslash: boolean): number => {
  let quote: string | null = null

  for (let i = line.start; i < line.end; i += 1) {
    const ch = chars[i]

    if (quote !== null) {
      if (backslash && ch === "\\") {
        i += 1
      } else if (ch === quote) {
        quote = null
      }

      continue
    }

    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }

    if (startsHashComment(chars, i, line.start, backslash)) {
      return i
    }
  }

  return -1
}

const startsHashComment = (chars: readonly string[], i: number, lineStart: number, backslash: boolean): boolean => {
  if (chars[i] !== "#") {
    return false
  }

  if (i === lineStart) {
    return true
  }

  if (chars[i - 1] !== " ") {
    return false
  }

  if (!backslash) {
    return true
  }

  let escapes = 0

  for (let j = i - 2; j >= lineStart && chars[j] === "\\"; j -= 1) {
    escapes += 1
  }

  return escapes % 2 === 0
}

const maskHtml = (chars: string[], active: boolean[]): void => {
  active.fill(true)
  let i = 0

  while (i < chars.length) {
    i = chars[i] === "<" ? maskHtmlFrom(chars, active, i) : i + 1
  }
}

const maskHtmlFrom = (chars: string[], active: boolean[], from: number): number => {
  if (chars.slice(from, from + 4).join("") === "<!--") {
    const close = findHtmlCommentEnd(chars, from + 4)
    const stop = close < 0 ? chars.length : close + 3
    deactivate(active, from, stop)

    return stop
  }

  const stop = htmlRunEnd(chars, chars.indexOf(">", from))
  deactivate(active, from, stop)
  maskAttributes(chars, active, from, stop)
  const name = htmlTagName(chars, from, stop)

  if (name === "script" || name === "style") {
    return maskRawText(chars, active, name, stop)
  }

  return stop
}

const findHtmlCommentEnd = (chars: readonly string[], from: number): number => {
  for (let i = from; i + 2 < chars.length; i += 1) {
    if (chars[i] === "-" && chars[i + 1] === "-" && chars[i + 2] === ">") {
      return i
    }
  }

  return -1
}

const htmlRunEnd = (chars: readonly string[], closeAt: number): number => (closeAt < 0 ? chars.length : closeAt + 1)

const htmlTagName = (chars: readonly string[], from: number, to: number): string | undefined => {
  const match = /^<\/?\s*([a-zA-Z0-9]+)/.exec(chars.slice(from, to).join(""))

  return match?.[1]?.toLowerCase()
}

const maskRawText = (chars: string[], active: boolean[], name: string, from: number): number => {
  const rest = chars.slice(from).join("")
  const match = new RegExp(`</${name}\\s*>`, "i").exec(rest)
  const bodyEnd = match?.index === undefined ? chars.length : from + match.index
  deactivate(active, from, bodyEnd)

  return bodyEnd
}

const deactivate = (active: boolean[], from: number, to: number): void => {
  for (let k = from; k < to; k += 1) {
    active[k] = false
  }
}

const maskAttributes = (chars: string[], active: boolean[], from: number, to: number): void => {
  let i = from

  while (i < to) {
    const ch = chars[i]

    if (ch === '"' || ch === "'") {
      const end = chars.indexOf(ch, i + 1)
      const stop = end < 0 || end >= to ? to : end + 1

      for (let k = i + 1; k < stop - 1; k += 1) {
        active[k] = true
      }

      i = stop
      continue
    }

    i += 1
  }
}

export const detectJaSpace = (input: string, options: JaSpaceOptions): Violation[] => {
  const view = buildView(input, options.mode)
  const result: Violation[] = []

  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== " ") {
      continue
    }

    const before = view[i - 1]
    const after = view[i + 1]
    let direction: Direction | null = null

    if (isJp(before) && isWordStart(after)) {
      direction = "jp-to-ascii"
    } else if (asciiWordEndsAt(view, i - 1) && isJp(after)) {
      direction = "ascii-to-jp"
    }

    if (direction === null) {
      continue
    }

    const { line, column } = lineColumnAt(input, i)
    result.push({
      index: i,
      line,
      column,
      direction,
      before: before ?? "",
      after: after ?? ""
    })
  }

  return result
}

export interface JaSpaceFix {
  readonly fixed: string
  readonly violations: Violation[]
}

export const fixJaSpace = (input: string, options: JaSpaceOptions): JaSpaceFix => {
  const violations = detectJaSpace(input, options)

  if (violations.length === 0) {
    return { fixed: input, violations }
  }

  const remove = new Set(violations.map((violation) => violation.index))

  const fixed = Array.from(input)
    .filter((_, index) => !remove.has(index))
    .join("")

  return { fixed, violations }
}

export const modeForExtension = (extension: string): MaskMode | null => {
  switch (extension.toLowerCase()) {
    case ".md":
      return "markdown"
    case ".ts":
    case ".js":
      return "typescript"
    case ".yml":
    case ".yaml":
      return "yaml"
    case ".sh":
      return "shell"
    case ".html":
      return "html"
    case ".json":
      return "plain"
    default:
      return null
  }
}
