export const FORMAT_VERSION = 1

export const RESULTS_FILE = "results.sarif"

export type ReviewKind = "file" | "folder" | "diff"
export type Level = "error" | "warning" | "note"
export type DiffSide = "before" | "after"
export type DiffStatus = "added" | "deleted" | "modified"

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
  readonly snapshotStored: boolean
}

export interface Finding {
  readonly guid: string
  readonly criterionId: string
  readonly level: Level
  readonly message: string
  readonly artifactIndex: number
  readonly region: Region
}

export interface DiffPair {
  readonly path: string
  readonly status: DiffStatus
  readonly before: number | null
  readonly after: number | null
}

export interface DiffInfo {
  readonly before: string
  readonly after: string
  readonly pairs: ReadonlyArray<DiffPair>
}

export interface ReviewRun {
  readonly kind: ReviewKind
  readonly tool: { readonly name: string; readonly version: string }
  readonly startTime: string
  readonly endTime: string
  readonly successful: boolean
  readonly targets: ReadonlyArray<string>
  readonly criteria: ReadonlyArray<Criterion>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly findings: ReadonlyArray<Finding>
  readonly diff?: DiffInfo
}

const SCHEMA_URI = "https://json.schemastore.org/sarif-2.1.0.json"

const regionJson = (region: Region): Record<string, number> => {
  const json: Record<string, number> = { startLine: region.startLine }
  if (region.startColumn !== undefined) json["startColumn"] = region.startColumn
  if (region.endLine !== undefined) json["endLine"] = region.endLine
  if (region.endColumn !== undefined) json["endColumn"] = region.endColumn
  return json
}

const diffJson = (diff: DiffInfo | undefined): Record<string, unknown> =>
  diff === undefined ? {} : { before: { path: diff.before }, after: { path: diff.after }, pairs: diff.pairs }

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
        properties: { reviewRun: { originalPath: artifact.originalPath, snapshotStored: artifact.snapshotStored } }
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
      properties: {
        reviewRun: { formatVersion: FORMAT_VERSION, kind: run.kind, targets: run.targets, ...diffJson(run.diff) }
      }
    }
  ]
})

export const renderSarif = (run: ReviewRun): string => `${JSON.stringify(toSarif(run), undefined, 2)}\n`
