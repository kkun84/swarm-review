import { Result } from "effect"
import { replaceLines, type Fix } from "./fix.ts"
import { replyId, replyState, replyText, sortReplies, type FindingState, type Reply } from "./finding-response.ts"
import { fencedBlock } from "./markdown.ts"
import { baseName, folderUri, isSafeRelativePath, pathToUri } from "./paths.ts"

export const RESULT_EXTENSION = ".reviewdesk.sarif"

export const FORMAT_VERSION = 2

export const resultFile = (historyFolder: string, runId: string): string => `${historyFolder}/${runId}${RESULT_EXTENSION}`

export const isResultFile = (name: string): boolean => name.length > RESULT_EXTENSION.length && name.endsWith(RESULT_EXTENSION)

export const resultId = (path: string): string => {
  const name = baseName(path)

  return isResultFile(name) ? name.slice(0, -RESULT_EXTENSION.length) : name
}

export type ReviewKind = "paths" | "diff"

export type Level = "error" | "warning" | "note"

export type DiffSide = "before" | "after"

export interface Region {
  readonly startLine: number
  readonly startColumn?: number
  readonly endLine?: number
  readonly endColumn?: number
}

export interface LineSpan {
  readonly startLine: number
  readonly endLine: number
}

export const lineSpan = (region: Region): LineSpan => {
  const end = region.endLine ?? region.startLine

  return { startLine: region.startLine, endLine: end > region.startLine && region.endColumn === 1 ? end - 1 : end }
}

export interface Target {
  readonly path: string
  readonly directory: boolean
}

export interface Tool {
  readonly name: string
  readonly version?: string
  readonly informationUri?: string
}

export interface Rule {
  readonly id: string
  readonly shortDescription?: string
  readonly fullDescription?: string
  readonly helpUri?: string
}

export const ruleLabel = (rule: Rule): string => rule.shortDescription ?? rule.id

export interface CriterionDocument {
  readonly ruleId: string
  readonly body: string
}

export interface Criteria {
  readonly folder: string
  readonly documents: ReadonlyArray<CriterionDocument>
  readonly unfinished: ReadonlyArray<string>
}

export interface Artifact {
  readonly side: DiffSide | undefined
  readonly path: string
  readonly contents: string
}

export interface Finding {
  readonly guid: string
  readonly ruleId: string
  readonly level: Level
  readonly message: string
  readonly artifactIndex: number
  readonly region: Region
  readonly fix?: Fix
  readonly replies: ReadonlyArray<Reply>
}

type Answered = Pick<Finding, "replies">

const stateChanges = (finding: Answered): ReadonlyArray<Reply> =>
  sortReplies(finding.replies).filter((reply) => replyState(reply) !== undefined)

export const stateOf = (finding: Answered): FindingState =>
  stateChanges(finding).reduce<FindingState>((state, reply) => replyState(reply) ?? state, "open")

export const notPlannedReason = (finding: Answered): string | undefined => {
  const last = stateChanges(finding).at(-1)

  return last?.action === "dismiss" ? last.reason : undefined
}

export const requiresAction = (finding: Finding): boolean => finding.level !== "note" && stateOf(finding) === "open"

export type DiffStatus = "added" | "deleted" | "modified" | "renamed" | "copied"

export type DiffPairOf<A> =
  | { readonly status: "added"; readonly before: null; readonly after: A }
  | { readonly status: "deleted"; readonly before: A; readonly after: null }
  | { readonly status: "modified" | "renamed" | "copied"; readonly before: A; readonly after: A }

export type DiffPair = DiffPairOf<number>

export type DiffChange = DiffPairOf<string>

const changeKey = (change: DiffChange): string => `${change.after ?? change.before}\u0000${change.status}`

export const sortChanges = (changes: ReadonlyArray<DiffChange>): ReadonlyArray<DiffChange> =>
  changes.toSorted((left, right) => (changeKey(left) < changeKey(right) ? -1 : 1))

export const DIFF_STATUSES: ReadonlyArray<DiffStatus> = ["added", "deleted", "modified", "renamed", "copied"]

export const diffPair = <A>(status: DiffStatus, before: A | null, after: A | null): DiffPairOf<A> | undefined => {
  if (status === "added") return before === null && after !== null ? { status, before: null, after } : undefined

  if (status === "deleted") return before !== null && after === null ? { status, before, after: null } : undefined

  return before !== null && after !== null ? { status, before, after } : undefined
}

export const pairWithAfter = <A>(pairs: ReadonlyArray<DiffPairOf<A>>, after: A): number | undefined => {
  const at = pairs.findIndex((pair) => pair.after === after)

  return at === -1 ? undefined : at
}

export interface Revision {
  readonly repositoryUri: string
  readonly revisionId: string
  readonly branch?: string
}

export interface DiffBaseline {
  readonly label?: string
  readonly revision: Revision
}

export type DiffState =
  | (DiffBaseline & { readonly workingTree?: never })
  | { readonly label?: string; readonly workingTree: string; readonly revision?: never }

export interface DiffInfo {
  readonly before: DiffBaseline
  readonly after: DiffState
  readonly changes: ReadonlyArray<DiffChange>
  readonly pairs: ReadonlyArray<DiffPair>
}

export const SOURCE_ROOT = "%SRCROOT%"

export const STATE_BASES = { before: "BEFORE", after: "AFTER" } as const

export const CRITERIA_BASE = "CRITERIA"

export const baseIdOf = (side: DiffSide | undefined): string => (side === undefined ? SOURCE_ROOT : STATE_BASES[side])

const UNFINISHED_MESSAGE = "この観点のレビューを終えていません"

interface RunRecord {
  readonly guid: string
  readonly tool: Tool
  readonly startTime: string
  readonly endTime: string
  readonly successful: boolean
  readonly rules: ReadonlyArray<Rule>
  readonly criteria?: Criteria
  readonly artifacts: ReadonlyArray<Artifact>
  readonly findings: ReadonlyArray<Finding>
}

export type RunInput =
  | (RunRecord & { readonly kind: "paths"; readonly targets: ReadonlyArray<Target>; readonly files: ReadonlyArray<string> })
  | (RunRecord & { readonly kind: "diff"; readonly diff: DiffInfo })

declare const CHECKED: unique symbol

export type ReviewRun = RunInput & { readonly [CHECKED]: true }

export type RunProblem =
  | { readonly kind: "EmptyRuleId"; readonly rule: number }
  | { readonly kind: "DuplicateRuleId"; readonly rule: number; readonly id: string }
  | { readonly kind: "CriterionRuleId"; readonly rule: number; readonly id: string }
  | { readonly kind: "NotHttpUri"; readonly rule: number | undefined; readonly uri: string }
  | { readonly kind: "UnknownRule"; readonly finding: number; readonly id: string }
  | { readonly kind: "DuplicateGuid"; readonly finding: number }
  | { readonly kind: "UnknownCriterion"; readonly where: "documents" | "unfinished"; readonly at: number; readonly id: string }

export const isHttpUri = (text: string): boolean => URL.canParse(text) && /^https?:$/u.test(new URL(text).protocol)

const repeatedAt = (values: ReadonlyArray<string>): ReadonlyArray<number> => {
  const seen = new Set<string>()

  return values.flatMap((value, at) => {
    const known = seen.has(value)
    seen.add(value)

    return known ? [at] : []
  })
}

const ruleProblems = (run: RunInput): ReadonlyArray<RunProblem> => {
  const ids = run.rules.map((rule) => rule.id)
  const duplicated = new Set(repeatedAt(ids))

  return run.rules.flatMap((rule, at): ReadonlyArray<RunProblem> => {
    if (rule.id === "") return [{ kind: "EmptyRuleId", rule: at }]

    if (duplicated.has(at)) return [{ kind: "DuplicateRuleId", rule: at, id: rule.id }]

    if (run.criteria !== undefined && !isSafeRelativePath(rule.id)) return [{ kind: "CriterionRuleId", rule: at, id: rule.id }]

    return rule.helpUri === undefined || isHttpUri(rule.helpUri) ? [] : [{ kind: "NotHttpUri", rule: at, uri: rule.helpUri }]
  })
}

const toolProblems = (run: RunInput): ReadonlyArray<RunProblem> => {
  const uri = run.tool.informationUri

  return uri === undefined || isHttpUri(uri) ? [] : [{ kind: "NotHttpUri", rule: undefined, uri }]
}

const unknownRules = (
  run: RunInput,
  ids: ReadonlyArray<string>,
  problem: (id: string, at: number) => RunProblem
): ReadonlyArray<RunProblem> => {
  const known = new Set(run.rules.map((rule) => rule.id))

  return ids.flatMap((id, at) => (known.has(id) ? [] : [problem(id, at)]))
}

const findingProblems = (run: RunInput): ReadonlyArray<RunProblem> => {
  const unknown = unknownRules(
    run,
    run.findings.map((finding) => finding.ruleId),
    (id, at) => ({ kind: "UnknownRule", finding: at, id })
  )

  const repeated = repeatedAt(run.findings.map((finding) => finding.guid)).map((at): RunProblem => ({ kind: "DuplicateGuid", finding: at }))

  return [...unknown, ...repeated]
}

const criteriaProblems = (run: RunInput): ReadonlyArray<RunProblem> => {
  if (run.criteria === undefined) return []

  const documents = run.criteria.documents.map((document) => document.ruleId)

  return [
    ...unknownRules(run, documents, (id, at) => ({ kind: "UnknownCriterion", where: "documents", at, id })),
    ...unknownRules(run, run.criteria.unfinished, (id, at) => ({ kind: "UnknownCriterion", where: "unfinished", at, id }))
  ]
}

export type RunProblems = ReadonlyArray<RunProblem>

const problemsOf = (run: RunInput): RunProblems => [
  ...toolProblems(run),
  ...ruleProblems(run),
  ...criteriaProblems(run),
  ...findingProblems(run)
]

const isReviewRun = (run: RunInput): run is ReviewRun => problemsOf(run).length === 0

export const reviewRun = (run: RunInput): Result.Result<ReviewRun, RunProblems> =>
  isReviewRun(run) ? Result.succeed(run) : Result.fail(problemsOf(run))

export const runProblemMessage = (problem: RunProblem): string => {
  if (problem.kind === "EmptyRuleId") return "観点のidが空です"

  if (problem.kind === "DuplicateRuleId") return `前の観点と同じidです(${problem.id})`

  if (problem.kind === "CriterionRuleId") return `観点フォルダの中を指す相対パスではありません(${problem.id})`

  if (problem.kind === "NotHttpUri") return `httpかhttpsのURIではありません(${problem.uri})`

  if (problem.kind === "DuplicateGuid") return "前の指摘と同じです"

  return `tool.driver.rulesにありません(${problem.id})`
}

export const ruleOf = (run: ReviewRun, ruleId: string): Rule | undefined => run.rules.find((rule) => rule.id === ruleId)

const criterionDocument = (run: RunInput, ruleId: string): CriterionDocument | undefined =>
  run.criteria?.documents.find((document) => document.ruleId === ruleId)

export interface Criterion {
  readonly rule: Rule
  readonly document: CriterionDocument
}

export const criteriaOf = (run: ReviewRun): ReadonlyArray<Criterion> =>
  run.rules.flatMap((rule) => {
    const document = criterionDocument(run, rule.id)

    return document === undefined ? [] : [{ rule, document }]
  })

export const criterionOf = (run: ReviewRun, ruleId: string): Criterion | undefined =>
  criteriaOf(run).find((criterion) => criterion.rule.id === ruleId)

const SCHEMA_URI = "https://json.schemastore.org/sarif-2.1.0.json"

const escapeBraces = (text: string): string => text.replaceAll("{", "{{").replaceAll("}", "}}")

const messageOf = (text: string | undefined) => (text === undefined ? undefined : { text: escapeBraces(text) })

const ruleJson = (rule: Rule, document: CriterionDocument | undefined) => {
  const shortDescription = messageOf(rule.shortDescription)
  const fullDescription = messageOf(rule.fullDescription)

  return {
    id: rule.id,
    ...(shortDescription === undefined ? {} : { shortDescription }),
    ...(fullDescription === undefined ? {} : { fullDescription }),
    ...(rule.helpUri === undefined ? {} : { helpUri: rule.helpUri }),
    ...(document === undefined
      ? {}
      : {
          help: {
            text: escapeBraces(rule.fullDescription ?? ruleLabel(rule)),
            markdown: escapeBraces(fencedBlock(document.body, "markdown"))
          }
        })
  }
}

const locationOf = (side: DiffSide | undefined, path: string) => ({ uri: pathToUri(path), uriBaseId: baseIdOf(side) })

const stateJson = (state: DiffState) => ({
  ...(state.workingTree === undefined ? {} : { uri: folderUri(state.workingTree), uriBaseId: SOURCE_ROOT }),
  ...(state.label === undefined ? {} : { description: { text: state.label } })
})

interface ProvenanceJson extends Revision {
  readonly mappedTo: { readonly uriBaseId: string }
}

const basesJson = (run: ReviewRun) => {
  const bases = {
    ...(run.criteria === undefined ? {} : { [CRITERIA_BASE]: { uri: folderUri(run.criteria.folder), uriBaseId: SOURCE_ROOT } }),
    ...(run.kind === "diff" ? { [STATE_BASES.before]: stateJson(run.diff.before), [STATE_BASES.after]: stateJson(run.diff.after) } : {})
  }

  return Object.keys(bases).length === 0 ? {} : { originalUriBaseIds: bases }
}

const provenanceJson = (run: ReviewRun): { readonly versionControlProvenance?: Array<ProvenanceJson> } =>
  run.kind === "diff" && run.diff.after.revision !== undefined
    ? { versionControlProvenance: [{ ...run.diff.after.revision, mappedTo: { uriBaseId: STATE_BASES.after } }] }
    : {}

const CHANGE_ROLES = { added: "added", copied: "added", modified: "modified", renamed: "renamed", deleted: "deleted" } as const

const changeRole = (pair: DiffPair | undefined) => (pair === undefined ? ("unmodified" as const) : CHANGE_ROLES[pair.status])

const pairOf = (run: ReviewRun, artifact: Artifact, at: number): DiffPair | undefined => {
  if (run.kind !== "diff" || artifact.side !== "after") return undefined

  const owner = pairWithAfter(run.diff.pairs, at)

  return owner === undefined ? undefined : run.diff.pairs[owner]
}

const previousOf = (run: ReviewRun, pair: DiffPair | undefined) => {
  const before = pair?.before ?? null

  if (before === null) {
    return {}
  }

  const source = run.artifacts[before]

  if (source === undefined) {
    return {}
  }

  return { properties: { reviewRun: { previous: { ...locationOf(source.side, source.path), index: before } } } }
}

const isScanned = (run: ReviewRun, artifact: Artifact, pair: DiffPair | undefined): boolean =>
  run.kind === "paths" ? run.files.includes(artifact.path) : pair !== undefined

const scanRole = (run: ReviewRun, artifact: Artifact, pair: DiffPair | undefined, at: number) => {
  if (isScanned(run, artifact, pair)) return ["analysisTarget" as const]

  return run.findings.some((finding) => finding.artifactIndex === at) ? ["resultFile" as const] : []
}

const artifactJson = (run: ReviewRun, artifact: Artifact, at: number) => {
  const pair = pairOf(run, artifact, at)

  const roles = [...scanRole(run, artifact, pair, at), ...(artifact.side === "after" ? [changeRole(pair)] : [])]

  return {
    location: locationOf(artifact.side, artifact.path),
    ...(roles.length === 0 ? {} : { roles }),
    contents: { text: artifact.contents },
    ...previousOf(run, pair)
  }
}

const pathEntries = (run: Extract<ReviewRun, { kind: "paths" }>) => {
  const snapshots = new Set(run.artifacts.map((artifact) => artifact.path))
  const directories = new Set(run.targets.filter((target) => target.directory).map((target) => target.path))
  const paths = [...new Set([...run.files, ...directories])].toSorted()

  return paths.flatMap((path) =>
    snapshots.has(path)
      ? []
      : [
          {
            location: locationOf(undefined, path),
            roles: directories.has(path) ? ["analysisTarget" as const, "directory" as const] : ["analysisTarget" as const]
          }
        ]
  )
}

const isSnapshotted = (run: Extract<ReviewRun, { kind: "diff" }>, change: DiffChange): boolean =>
  run.diff.pairs.some((pair) => pair.after !== null && run.artifacts[pair.after]?.path === change.after)

const changeEntry = (change: DiffChange) => {
  if (change.after === null) {
    return { location: locationOf("before", change.before), roles: ["analysisTarget" as const, "deleted" as const] }
  }

  return {
    location: locationOf("after", change.after),
    roles: ["analysisTarget" as const, CHANGE_ROLES[change.status]],
    ...(change.before === null ? {} : { properties: { reviewRun: { previous: locationOf("before", change.before) } } })
  }
}

const listedArtifacts = (run: ReviewRun) =>
  run.kind === "paths"
    ? pathEntries(run)
    : run.diff.changes.filter((change) => !isSnapshotted(run, change)).map((change) => changeEntry(change))

const ruleIndexOf = (run: ReviewRun, ruleId: string): number => run.rules.findIndex((rule) => rule.id === ruleId)

const unfinished = (run: ReviewRun) =>
  (run.criteria?.unfinished ?? []).map((id) => ({
    level: "error" as const,
    message: { text: UNFINISHED_MESSAGE },
    associatedRule: { id, index: ruleIndexOf(run, id) }
  }))

export const replyJson = (reply: Reply) => {
  const state = replyState(reply)

  return {
    id: replyId(reply),
    timeUtc: reply.time,
    author: { name: reply.author.name, kind: reply.author.kind },
    message: { text: replyText(reply) },
    ...(state === undefined ? {} : { state })
  }
}

export const MANAGED_SUPPRESSION = { kind: "external", status: "accepted" } as const

export const suppressionsJson = (finding: Answered) => {
  const reason = notPlannedReason(finding)

  return reason === undefined ? [] : [{ ...MANAGED_SUPPRESSION, justification: reason }]
}

const repliesJson = (finding: Finding) => ({
  suppressions: suppressionsJson(finding),
  ...(finding.replies.length === 0
    ? {}
    : { properties: { reviewRun: { replies: sortReplies(finding.replies).map((reply) => replyJson(reply)) } } })
})

const fixesJson = (finding: Finding, artifact: Artifact | undefined) => {
  if (finding.fix === undefined || artifact === undefined) return {}

  const replacement = replaceLines(artifact.contents, lineSpan(finding.region), finding.fix.lines)

  return {
    fixes: [
      {
        description: { text: escapeBraces(finding.fix.description) },
        artifactChanges: [
          {
            artifactLocation: { ...locationOf(artifact.side, artifact.path), index: finding.artifactIndex },
            replacements: [{ deletedRegion: replacement.deletedRegion, insertedContent: { text: replacement.insertedContent } }]
          }
        ]
      }
    ]
  }
}

const invocationJson = (run: ReviewRun) => ({
  executionSuccessful: run.successful,
  startTimeUtc: run.startTime,
  endTimeUtc: run.endTime,
  toolExecutionNotifications: unfinished(run)
})

const driverJson = (run: ReviewRun) => {
  const { name, version, informationUri } = run.tool

  return {
    name,
    ...(version === undefined ? {} : { version, fullName: `${name} ${version}` }),
    ...(informationUri === undefined ? {} : { informationUri }),
    rules: run.rules.map((rule) => ruleJson(rule, criterionDocument(run, rule.id)))
  }
}

const resultJson = (run: ReviewRun, finding: Finding) => {
  const artifact = run.artifacts[finding.artifactIndex]

  return {
    guid: finding.guid,
    ruleId: finding.ruleId,
    ruleIndex: ruleIndexOf(run, finding.ruleId),
    level: finding.level,
    message: { text: escapeBraces(finding.message) },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { ...(artifact === undefined ? {} : locationOf(artifact.side, artifact.path)), index: finding.artifactIndex },
          region: finding.region
        }
      }
    ],
    ...fixesJson(finding, artifact),
    ...repliesJson(finding)
  }
}

export const toSarif = (run: ReviewRun) => ({
  $schema: SCHEMA_URI,
  version: "2.1.0" as const,
  runs: [
    {
      tool: { driver: driverJson(run) },
      automationDetails: { guid: run.guid },
      invocations: [invocationJson(run)],
      ...basesJson(run),
      ...provenanceJson(run),
      columnKind: "utf16CodeUnits" as const,
      artifacts: [...run.artifacts.map((artifact, at) => artifactJson(run, artifact, at)), ...listedArtifacts(run)],
      results: run.findings.map((finding) => resultJson(run, finding)),
      ...(run.kind === "diff" ? { properties: { reviewRun: { baseRevision: run.diff.before.revision } } } : {})
    }
  ],
  properties: { reviewRun: { formatVersion: FORMAT_VERSION } }
})

export const renderSarif = (run: ReviewRun): string => `${JSON.stringify(toSarif(run), undefined, 2)}\n`
