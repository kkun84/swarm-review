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
  readonly snapshot: string
  readonly completed: boolean
}

export interface Artifact {
  readonly uri: string
  readonly originalPath: string
  readonly encoding: string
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

export const pairOwning = <A>(pairs: ReadonlyArray<DiffPairOf<A>>, side: DiffSide, value: A): number | undefined => {
  const on = (pair: DiffPairOf<A>): A | null => (side === "before" ? pair.before : pair.after)
  const primary = pairs.findIndex((pair) => on(pair) === value && pair.status !== "copied")
  const any = primary === -1 ? pairs.findIndex((pair) => on(pair) === value) : primary
  return any === -1 ? undefined : any
}

export interface DiffState {
  readonly path: string
  readonly label?: string
}

export interface DiffInfo {
  readonly before: DiffState
  readonly after: DiffState
  readonly pairs: ReadonlyArray<DiffPair>
}

const SNAPSHOT_DIR = "snapshot"

const PARENT_IN_SNAPSHOT = "@parent"

export const snapshotPath = (side: DiffSide | undefined, path: string): string => {
  const inside = path
    .split("/")
    .map((segment) => (segment === ".." ? PARENT_IN_SNAPSHOT : segment))
    .join("/")
  return side === undefined ? `${SNAPSHOT_DIR}/${inside}` : `${SNAPSHOT_DIR}/${side}/${inside}`
}

export const sideOfUri = (uri: string): DiffSide | undefined =>
  uri.startsWith(`${SNAPSHOT_DIR}/before/`) ? "before" : uri.startsWith(`${SNAPSHOT_DIR}/after/`) ? "after" : undefined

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

const regionJson = (region: Region): Record<string, number> => {
  const json: Record<string, number> = { startLine: region.startLine }
  if (region.startColumn !== undefined) json["startColumn"] = region.startColumn
  if (region.endLine !== undefined) json["endLine"] = region.endLine
  if (region.endColumn !== undefined) json["endColumn"] = region.endColumn
  return json
}

const stateJson = (state: DiffState): Record<string, string> =>
  state.label === undefined ? { path: state.path } : { path: state.path, label: state.label }

const kindJson = (run: ReviewRun): Record<string, unknown> =>
  run.kind === "diff"
    ? { kind: run.kind, before: stateJson(run.diff.before), after: stateJson(run.diff.after), pairs: run.diff.pairs }
    : { kind: run.kind, targets: run.targets }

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
            properties: { reviewRun: { criteriaSnapshot: criterion.snapshot, completed: criterion.completed } }
          }))
        }
      },
      invocations: [{ executionSuccessful: run.successful, startTimeUtc: run.startTime, endTimeUtc: run.endTime }],
      columnKind: "utf16CodeUnits" as const,
      artifacts: run.artifacts.map((artifact) => ({
        location: { uri: artifact.uri },
        roles: ["analysisTarget" as const],
        encoding: artifact.encoding,
        properties: { reviewRun: { originalPath: artifact.originalPath } }
      })),
      results: run.findings.map((finding) => ({
        guid: finding.guid,
        ruleId: finding.criterionId,
        ruleIndex: run.criteria.findIndex((criterion) => criterion.id === finding.criterionId),
        level: finding.level,
        message: { text: finding.message, markdown: finding.message },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: run.artifacts[finding.artifactIndex]?.uri, index: finding.artifactIndex },
              region: regionJson(finding.region)
            }
          }
        ]
      })),
      properties: { reviewRun: { formatVersion: FORMAT_VERSION, ...kindJson(run) } }
    }
  ]
})

export const renderSarif = (run: ReviewRun): string => `${JSON.stringify(toSarif(run), undefined, 2)}\n`
