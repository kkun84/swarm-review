import type { FindingDraft } from "./findings.ts"
import type { Manifest, ManifestPair } from "./manifest.ts"
import type { Artifact, DiffPair, Finding, ReviewRun } from "./review-run.ts"

export interface Assembled {
  readonly run: ReviewRun
  readonly unusedSnapshots: ReadonlyArray<string>
}

const keptFiles = (manifest: Manifest, findings: ReadonlyArray<FindingDraft>): ReadonlySet<number> => {
  const withFindings = new Set(findings.map((finding) => finding.fileIndex))
  if (manifest.kind !== "diff") {
    return withFindings
  }
  const reviewedPaths = new Set(manifest.files.flatMap((file, at) => (withFindings.has(at) ? [file.path] : [])))
  return new Set(manifest.files.flatMap((file, at) => (reviewedPaths.has(file.path) ? [at] : [])))
}

const diffPairs = (pairs: ReadonlyArray<ManifestPair>, files: Manifest["files"]): ReadonlyArray<DiffPair> => {
  const indexes = new Map(files.map((file, at) => [`${file.side ?? ""}:${file.path}`, at]))
  const at = (side: "before" | "after", path: string): number | null => indexes.get(`${side}:${path}`) ?? null
  return pairs.map((pair) => ({ path: pair.path, status: pair.status, before: at("before", pair.path), after: at("after", pair.path) }))
}

export interface AssembleInput {
  readonly manifest: Manifest
  readonly findings: ReadonlyArray<FindingDraft & { readonly guid: string }>
  readonly endTime: string
  readonly missing: ReadonlyArray<string>
}

export const assemble = ({ manifest, findings, endTime, missing }: AssembleInput): Assembled => {
  const kept = keptFiles(manifest, findings)
  const keptSnapshots = new Set(manifest.files.flatMap((file, at) => (kept.has(at) ? [file.snapshot] : [])))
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
  return {
    run: {
      kind: manifest.kind,
      tool: manifest.tool,
      startTime: manifest.startTime,
      endTime,
      successful: missing.length === 0,
      targets: manifest.targets,
      criteria: manifest.criteria.map(({ id, name, snapshot }) => ({ id, name, snapshot, completed: !missing.includes(id) })),
      artifacts,
      findings: assembled,
      ...(manifest.diff === undefined
        ? {}
        : { diff: { before: manifest.diff.before, after: manifest.diff.after, pairs: diffPairs(manifest.diff.pairs, manifest.files) } })
    },
    unusedSnapshots: manifest.files.map((file) => file.snapshot).filter((snapshot) => !keptSnapshots.has(snapshot))
  }
}
