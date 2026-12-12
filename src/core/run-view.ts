import { pairOwning, RESULTS_FILE, sideOfUri, type DiffSide, type Finding, type ReviewRun } from "./review-run.ts"

export interface FileFindings {
  readonly path: string
  readonly artifact?: number
  readonly pair?: number
  readonly side?: DiffSide
  readonly from?: string
  readonly findings: ReadonlyArray<Finding>
}

const findingsByArtifact = (run: ReviewRun): ReadonlyMap<number, ReadonlyArray<Finding>> => {
  const grouped = new Map<number, Array<Finding>>()

  for (const finding of run.findings) {
    grouped.set(finding.artifactIndex, [...(grouped.get(finding.artifactIndex) ?? []), finding])
  }

  return grouped
}

const diffFiles = (
  run: Extract<ReviewRun, { kind: "diff" }>,
  grouped: ReadonlyMap<number, ReadonlyArray<Finding>>
): ReadonlyArray<FileFindings> => {
  const byPair = new Map<number, Array<Finding>>()
  const unpaired: Array<FileFindings> = []

  for (const [at, findings] of grouped) {
    const artifact = run.artifacts[at]
    const side = artifact === undefined ? undefined : sideOfUri(artifact.uri)
    const owner = side === undefined ? undefined : pairOwning(run.diff.pairs, side, at)

    if (owner === undefined) {
      unpaired.push({ path: artifact?.originalPath ?? "", artifact: at, ...(side === undefined ? {} : { side }), findings })
    } else {
      byPair.set(owner, [...(byPair.get(owner) ?? []), ...findings])
    }
  }

  const pathOf = (at: number | null): string | undefined => (at === null ? undefined : run.artifacts[at]?.originalPath)

  const paired = run.diff.pairs.flatMap((pair, at): ReadonlyArray<FileFindings> => {
    const findings = byPair.get(at) ?? []
    const from = pair.status === "renamed" || pair.status === "copied" ? pathOf(pair.before) : undefined

    return findings.length === 0
      ? []
      : [{ path: pathOf(pair.after) ?? pathOf(pair.before) ?? "", pair: at, ...(from === undefined ? {} : { from }), findings }]
  })

  return [...paired, ...unpaired]
}

export const filesWithFindings = (run: ReviewRun): ReadonlyArray<FileFindings> => {
  const grouped = findingsByArtifact(run)

  if (run.kind === "diff") {
    return diffFiles(run, grouped)
  }

  return run.artifacts.flatMap((artifact, at) => {
    const findings = grouped.get(at) ?? []

    return findings.length === 0 ? [] : [{ path: artifact.originalPath, artifact: at, findings }]
  })
}

const pad = (value: number): string => String(value).padStart(2, "0")

export const localTimeLabel = (time: Date): string =>
  `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`

export const affectsRunList = (pathInHistory: string): boolean => {
  const [, ...inRun] = pathInHistory.split("/")

  return inRun.length === 0 || inRun.join("/") === RESULTS_FILE
}
