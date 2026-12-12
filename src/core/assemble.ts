import type { FindingDraft } from "./findings.ts"
import type { Manifest } from "./manifest.ts"
import type { Artifact, Finding, ReviewRun } from "./review-run.ts"

export interface Assembled {
  readonly run: ReviewRun
  readonly unusedSnapshots: ReadonlyArray<string>
}

const keptFiles = (manifest: Manifest, findings: ReadonlyArray<FindingDraft>): ReadonlySet<number> => {
  const withFindings = new Set(findings.map((finding) => finding.fileIndex))
  const reviewedPaths = new Set(manifest.files.filter((_file, at) => withFindings.has(at)).map((file) => file.path))

  return new Set(manifest.files.flatMap((file, at) => (reviewedPaths.has(file.path) ? [at] : [])))
}

export interface AssembleInput {
  readonly manifest: Manifest
  readonly findings: ReadonlyArray<FindingDraft & { readonly guid: string }>
  readonly endTime: string
  readonly missing: ReadonlyArray<string>
}

export const assemble = ({ manifest, findings, endTime, missing }: AssembleInput): Assembled => {
  const kept = keptFiles(manifest, findings)
  const keptSnapshots = new Set(manifest.files.filter((_file, at) => kept.has(at)).map((file) => file.snapshot))

  const artifacts: ReadonlyArray<Artifact> = manifest.files.map((file, at) => ({
    uri: file.snapshot,
    originalPath: file.path,
    encoding: file.encoding,
    snapshotStored: kept.has(at)
  }))

  const assembled: ReadonlyArray<Finding> = findings.map((finding) => ({
    guid: finding.guid,
    criterionId: finding.criterionId,
    level: finding.level,
    message: finding.message,
    artifactIndex: finding.fileIndex,
    region: finding.region
  }))

  const record = {
    tool: manifest.tool,
    startTime: manifest.startTime,
    endTime,
    successful: missing.length === 0,
    targets: manifest.targets,
    criteria: manifest.criteria.map(({ id, name, snapshot }) => ({ id, name, snapshot, completed: !missing.includes(id) })),
    artifacts,
    findings: assembled
  }

  return {
    run: manifest.kind === "diff" ? { ...record, kind: manifest.kind, diff: manifest.diff } : { ...record, kind: manifest.kind },
    unusedSnapshots: manifest.files.map((file) => file.snapshot).filter((snapshot) => !keptSnapshots.has(snapshot))
  }
}
