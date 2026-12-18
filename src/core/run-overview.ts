import {
  ruleLabel,
  type DiffBaseline,
  type DiffState,
  type DiffStatus,
  type Level,
  type ReviewKind,
  type ReviewRun,
  type Target,
  type Tool
} from "./review-run.ts"
import { filesWithFindings, subjectLabel, type FileFindings } from "./run-view.ts"

interface RuleOverview {
  readonly id: string
  readonly title: string
  readonly findings: number
  readonly completed?: boolean
}

export interface Duration {
  readonly hours: number
  readonly minutes: number
  readonly seconds: number
}

interface ReviewedFile {
  readonly path: string
  readonly status?: DiffStatus
  readonly from?: string
  readonly findings: number
  readonly file?: number
}

export type ScopeOverview =
  | { readonly kind: "paths"; readonly targets: ReadonlyArray<Target> }
  | {
      readonly kind: "diff"
      readonly before: DiffBaseline
      readonly after: DiffState
    }

export interface RunOverview {
  readonly kind: ReviewKind
  readonly subject: string
  readonly successful: boolean
  readonly tool: Tool
  readonly startTime: string
  readonly endTime: string
  readonly duration: Duration | undefined
  readonly findings: number
  readonly levels: Readonly<Record<Level, number>>
  readonly files: ReadonlyArray<FileFindings>
  readonly reviewed: ReadonlyArray<ReviewedFile>
  readonly unreviewed: ReadonlyArray<number>
  readonly rules: ReadonlyArray<RuleOverview>
  readonly hasCriteria: boolean
  readonly scope: ScopeOverview
}

const SECONDS_PER_MINUTE = 60
const SECONDS_PER_HOUR = 3600
const MILLISECONDS_PER_SECOND = 1000

const durationOf = (startTime: string, endTime: string): Duration | undefined => {
  const elapsed = new Date(endTime).getTime() - new Date(startTime).getTime()

  if (!Number.isFinite(elapsed) || elapsed < 0) return undefined

  const total = Math.floor(elapsed / MILLISECONDS_PER_SECOND)

  return {
    hours: Math.floor(total / SECONDS_PER_HOUR),
    minutes: Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE),
    seconds: total % SECONDS_PER_MINUTE
  }
}

const findingStats = (run: ReviewRun) => {
  const levels = { error: 0, warning: 0, note: 0 }
  const byRule = new Map<string, number>()

  for (const finding of run.findings) {
    levels[finding.level] += 1
    byRule.set(finding.ruleId, (byRule.get(finding.ruleId) ?? 0) + 1)
  }

  return { levels, byRule }
}

const scopeOf = (run: ReviewRun): ScopeOverview =>
  run.kind === "paths" ? { kind: "paths", targets: run.targets } : { kind: "diff", before: run.diff.before, after: run.diff.after }

const indexByPath = (files: ReadonlyArray<FileFindings>, matches: (file: FileFindings) => boolean): ReadonlyMap<string, number> => {
  const index = new Map<string, number>()

  for (const [at, file] of files.entries()) {
    if (matches(file)) index.set(file.path, at)
  }

  return index
}

const lookupFindings = (path: string, files: ReadonlyArray<FileFindings>, index: ReadonlyMap<string, number>) => {
  const at = index.get(path)

  if (at === undefined) return { findings: 0 }

  const found = files[at]

  return found === undefined ? { findings: 0 } : { findings: found.findings.length, file: at }
}

const reviewedFiles = (run: ReviewRun, files: ReadonlyArray<FileFindings>): ReadonlyArray<ReviewedFile> => {
  if (run.kind === "paths") {
    const index = indexByPath(files, (file) => file.artifact !== undefined)

    return run.files.map((path) => ({ path, ...lookupFindings(path, files, index) }))
  }

  const index = indexByPath(files, (file) => file.pair !== undefined)

  return run.diff.changes.map((change) => {
    const path = change.after ?? change.before
    const from = change.status === "renamed" || change.status === "copied" ? { from: change.before } : {}
    const found = change.after === null ? { findings: 0 } : lookupFindings(change.after, files, index)

    return { path, status: change.status, ...from, ...found }
  })
}

const rulesOf = (run: ReviewRun, byRule: ReadonlyMap<string, number>): ReadonlyArray<RuleOverview> => {
  const unfinished = new Set(run.criteria?.unfinished)

  return run.rules.map((rule) => ({
    id: rule.id,
    title: ruleLabel(rule),
    findings: byRule.get(rule.id) ?? 0,
    ...(run.criteria === undefined ? {} : { completed: !unfinished.has(rule.id) })
  }))
}

const summary = (run: ReviewRun) => {
  const { levels, byRule } = findingStats(run)

  return {
    kind: run.kind,
    subject: subjectLabel(run),
    successful: run.successful,
    tool: run.tool,
    startTime: run.startTime,
    endTime: run.endTime,
    duration: durationOf(run.startTime, run.endTime),
    findings: run.findings.length,
    levels,
    rules: rulesOf(run, byRule),
    hasCriteria: run.criteria !== undefined,
    scope: scopeOf(run)
  }
}

export const runOverview = (run: ReviewRun): RunOverview => {
  const files = filesWithFindings(run)
  const reviewed = reviewedFiles(run, files)
  const listed = new Set(reviewed.map((file) => file.file))

  return {
    ...summary(run),
    files,
    reviewed,
    unreviewed: files.flatMap((_, at) => (listed.has(at) ? [] : [at]))
  }
}
