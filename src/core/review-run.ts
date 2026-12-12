import { folderUri, isWithin, pathToUri } from "./paths.ts"

export const FORMAT_VERSION = 1

export const RESULT_EXTENSION = ".sarif"

export const resultFile = (historyFolder: string, runId: string): string => `${historyFolder}/${runId}${RESULT_EXTENSION}`

export const isResultFile = (name: string): boolean => name.length > RESULT_EXTENSION.length && name.endsWith(RESULT_EXTENSION)

export type ReviewKind = "paths" | "diff"

export type Level = "error" | "warning" | "note"

export type DiffSide = "before" | "after"

export interface Region {
  readonly startLine: number
  readonly startColumn?: number
  readonly endLine?: number
  readonly endColumn?: number
}

export interface Criterion {
  readonly id: string
  readonly name: string
  readonly help: string
  readonly completed: boolean
}

export interface Artifact {
  readonly side: DiffSide | undefined
  readonly path: string
  readonly contents: string
}

export interface Finding {
  readonly guid: string
  readonly criterionId: string
  readonly level: Level
  readonly message: string
  readonly artifactIndex: number
  readonly region: Region
}

export type DiffStatus = "added" | "deleted" | "modified" | "renamed" | "copied"

export type DiffPairOf<A> =
  | { readonly status: "added"; readonly before: null; readonly after: A }
  | { readonly status: "deleted"; readonly before: A; readonly after: null }
  | { readonly status: "modified" | "renamed" | "copied"; readonly before: A; readonly after: A }

export type DiffPair = DiffPairOf<number>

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
  readonly pairs: ReadonlyArray<DiffPair>
}

const SNAPSHOT_DIR = "snapshot"

export const snapshotPath = (side: DiffSide | undefined, path: string): string =>
  side === undefined ? `${SNAPSHOT_DIR}/${path}` : `${SNAPSHOT_DIR}/${side}/${path}`

export const artifactKey = (artifact: Artifact): string => snapshotPath(artifact.side, artifact.path)

export const SOURCE_ROOT = "%SRCROOT%"

export const STATE_BASES = { before: "BEFORE", after: "AFTER" } as const

const baseIdOf = (side: DiffSide | undefined): string => (side === undefined ? SOURCE_ROOT : STATE_BASES[side])

const UNFINISHED_MESSAGE = "この観点のレビューを終えていません"

interface RunRecord {
  readonly tool: { readonly name: string; readonly version: string }
  readonly startTime: string
  readonly endTime: string
  readonly successful: boolean
  readonly criteria: ReadonlyArray<Criterion>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly findings: ReadonlyArray<Finding>
}

export type ReviewRun =
  | (RunRecord & { readonly kind: "paths"; readonly targets: ReadonlyArray<string> })
  | (RunRecord & { readonly kind: "diff"; readonly diff: DiffInfo })

const SCHEMA_URI = "https://json.schemastore.org/sarif-2.1.0.json"
const INFORMATION_URI = "https://github.com/kkun84/swarm-review"

const escapeBraces = (text: string): string => text.replaceAll("{", "{{").replaceAll("}", "}}")

const fenced = (markdown: string): string => {
  const longest = Math.max(0, ...[...markdown.matchAll(/`+/gu)].map(([run]) => run.length))
  const fence = "`".repeat(Math.max(3, longest + 1))

  return `${fence}markdown\n${markdown}\n${fence}`
}

const helpJson = (criterion: Criterion) => ({ text: escapeBraces(criterion.name), markdown: escapeBraces(fenced(criterion.help)) })

const locationOf = (side: DiffSide | undefined, path: string) => ({ uri: pathToUri(path), uriBaseId: baseIdOf(side) })

const stateJson = (state: DiffState) => ({
  ...(state.workingTree === undefined ? {} : { uri: folderUri(state.workingTree), uriBaseId: SOURCE_ROOT }),
  ...(state.label === undefined ? {} : { description: { text: state.label } })
})

interface ProvenanceJson extends Revision {
  readonly mappedTo: { readonly uriBaseId: string }
}

const diffJson = (
  diff: DiffInfo
): {
  readonly originalUriBaseIds: Record<string, ReturnType<typeof stateJson>>
  readonly versionControlProvenance?: Array<ProvenanceJson>
} => {
  const originalUriBaseIds = { [STATE_BASES.before]: stateJson(diff.before), [STATE_BASES.after]: stateJson(diff.after) }

  return diff.after.revision === undefined
    ? { originalUriBaseIds }
    : { originalUriBaseIds, versionControlProvenance: [{ ...diff.after.revision, mappedTo: { uriBaseId: STATE_BASES.after } }] }
}

const CHANGE_ROLES = { added: "added", copied: "added", modified: "modified", renamed: "renamed", deleted: "deleted" } as const

const changeRole = (pair: DiffPair | undefined) => (pair === undefined ? ("unmodified" as const) : CHANGE_ROLES[pair.status])

const pairOf = (run: ReviewRun, artifact: Artifact, at: number): DiffPair | undefined => {
  if (run.kind !== "diff" || artifact.side !== "after") return undefined

  const owner = pairWithAfter(run.diff.pairs, at)

  return owner === undefined ? undefined : run.diff.pairs[owner]
}

const previousOf = (run: ReviewRun, artifact: Artifact, pair: DiffPair | undefined) => {
  const before = pair?.before ?? null
  const source = before === null ? undefined : run.artifacts[before]

  if (before === null || source === undefined || source.path === artifact.path) {
    return {}
  }

  return { properties: { reviewRun: { previous: { ...locationOf(source.side, source.path), index: before } } } }
}

const isScanned = (run: ReviewRun, artifact: Artifact, pair: DiffPair | undefined): boolean =>
  run.kind === "paths" ? run.targets.some((target) => isWithin(artifact.path, target)) : pair !== undefined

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
    ...previousOf(run, artifact, pair)
  }
}

const targetArtifacts = (run: ReviewRun) =>
  run.kind === "paths"
    ? run.targets
        .filter((target) => !run.artifacts.some((artifact) => artifact.path === target))
        .map((target) => ({ location: locationOf(undefined, target), roles: ["analysisTarget" as const] }))
    : []

const unfinished = (run: ReviewRun) =>
  run.criteria.flatMap((criterion, at) =>
    criterion.completed
      ? []
      : [{ level: "error" as const, message: { text: UNFINISHED_MESSAGE }, associatedRule: { id: criterion.id, index: at } }]
  )

const invocationJson = (run: ReviewRun) => ({
  executionSuccessful: run.successful,
  startTimeUtc: run.startTime,
  endTimeUtc: run.endTime,
  toolExecutionNotifications: unfinished(run)
})

export const toSarif = (run: ReviewRun) => ({
  $schema: SCHEMA_URI,
  version: "2.1.0" as const,
  runs: [
    {
      tool: {
        driver: {
          name: run.tool.name,
          version: run.tool.version,
          informationUri: INFORMATION_URI,
          rules: run.criteria.map((criterion) => ({
            id: criterion.id,
            name: criterion.name,
            ...(criterion.help === "" ? {} : { help: helpJson(criterion) })
          }))
        }
      },
      invocations: [invocationJson(run)],
      ...(run.kind === "diff" ? diffJson(run.diff) : {}),
      columnKind: "utf16CodeUnits" as const,
      artifacts: [...run.artifacts.map((artifact, at) => artifactJson(run, artifact, at)), ...targetArtifacts(run)],
      results: run.findings.map((finding) => {
        const artifact = run.artifacts[finding.artifactIndex]

        return {
          guid: finding.guid,
          ruleId: finding.criterionId,
          ruleIndex: run.criteria.findIndex((criterion) => criterion.id === finding.criterionId),
          level: finding.level,
          message: { text: escapeBraces(finding.message) },
          locations: [
            {
              physicalLocation: {
                artifactLocation: {
                  ...(artifact === undefined ? {} : locationOf(artifact.side, artifact.path)),
                  index: finding.artifactIndex
                },
                region: finding.region
              }
            }
          ]
        }
      }),
      properties: {
        reviewRun: {
          formatVersion: FORMAT_VERSION,
          ...(run.kind === "diff" ? { baseRevision: run.diff.before.revision } : {})
        }
      }
    }
  ]
})

export const renderSarif = (run: ReviewRun): string => `${JSON.stringify(toSarif(run), undefined, 2)}\n`
