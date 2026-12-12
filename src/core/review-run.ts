import { folderUri, pathToUri } from "./paths.ts"

export const FORMAT_VERSION = 1

export const RESULTS_FILE = "results.sarif"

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

export interface DiffState {
  readonly path: string
  readonly label?: string
}

export interface DiffBaseline {
  readonly path: string
  readonly label: string
}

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

const locationOf = (side: DiffSide | undefined, path: string) => ({ uri: pathToUri(path), uriBaseId: baseIdOf(side) })

const stateJson = (state: DiffState) => ({
  uri: folderUri(state.path),
  uriBaseId: SOURCE_ROOT,
  ...(state.label === undefined ? {} : { description: { text: state.label } })
})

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

const isTarget = (run: ReviewRun, artifact: Artifact): boolean => run.kind === "paths" && run.targets.includes(artifact.path)

const artifactJson = (run: ReviewRun, artifact: Artifact, at: number) => {
  const pair = pairOf(run, artifact, at)

  const roles = [
    ...(isTarget(run, artifact) ? ["analysisTarget" as const] : []),
    ...(run.findings.some((finding) => finding.artifactIndex === at) ? ["resultFile" as const] : []),
    ...(artifact.side === "after" ? [changeRole(pair)] : [])
  ]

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
          rules: run.criteria.map((criterion) => ({
            id: criterion.id,
            name: criterion.name,
            ...(criterion.help === "" ? {} : { help: { text: criterion.help, markdown: criterion.help } })
          }))
        }
      },
      invocations: [invocationJson(run)],
      ...(run.kind === "diff"
        ? { originalUriBaseIds: { [STATE_BASES.before]: stateJson(run.diff.before), [STATE_BASES.after]: stateJson(run.diff.after) } }
        : {}),
      columnKind: "utf16CodeUnits" as const,
      artifacts: [...run.artifacts.map((artifact, at) => artifactJson(run, artifact, at)), ...targetArtifacts(run)],
      results: run.findings.map((finding) => {
        const artifact = run.artifacts[finding.artifactIndex]

        return {
          guid: finding.guid,
          ruleId: finding.criterionId,
          ruleIndex: run.criteria.findIndex((criterion) => criterion.id === finding.criterionId),
          level: finding.level,
          message: { text: finding.message, markdown: finding.message },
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
      properties: { reviewRun: { formatVersion: FORMAT_VERSION } }
    }
  ]
})

export const renderSarif = (run: ReviewRun): string => `${JSON.stringify(toSarif(run), undefined, 2)}\n`
