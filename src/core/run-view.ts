import { RESULTS_FILE, type Finding, type ReviewRun } from "./review-run.ts"

export interface FileFindings {
  readonly path: string
  readonly artifact?: number
  readonly pair?: number
  readonly findings: ReadonlyArray<Finding>
}

const findingsByArtifact = (run: ReviewRun): ReadonlyMap<number, ReadonlyArray<Finding>> => {
  const grouped = new Map<number, Array<Finding>>()
  for (const finding of run.findings) {
    grouped.set(finding.artifactIndex, [...(grouped.get(finding.artifactIndex) ?? []), finding])
  }
  return grouped
}

export const filesWithFindings = (run: ReviewRun): ReadonlyArray<FileFindings> => {
  const grouped = findingsByArtifact(run)
  const findingsOf = (indexes: ReadonlyArray<number | null>): ReadonlyArray<Finding> =>
    indexes.flatMap((at) => (at === null ? [] : (grouped.get(at) ?? [])))
  const files: ReadonlyArray<FileFindings> =
    run.diff === undefined
      ? run.artifacts.map((artifact, at) => ({ path: artifact.originalPath, artifact: at, findings: findingsOf([at]) }))
      : run.diff.pairs.map((pair, at) => ({ path: pair.path, pair: at, findings: findingsOf([pair.before, pair.after]) }))
  return files.filter((file) => file.findings.length > 0)
}

const pad = (value: number): string => String(value).padStart(2, "0")

export const localTimeLabel = (time: Date): string =>
  `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`

export const affectsRunList = (pathInHistory: string): boolean => {
  const segments = pathInHistory === "" ? [] : pathInHistory.split("/")
  return segments.length <= 1 || (segments.length === 2 && segments[1] === RESULTS_FILE)
}
