/**
 * 作業状態と指摘から、完成した実行(`ReviewRun`)を組み立てる。
 */
import type { FindingDraft } from "./findings.ts"
import type { Manifest, ManifestPair } from "./manifest.ts"
import type { Artifact, DiffPair, Finding, ReviewRun } from "./review-run.ts"

export interface Assembled {
  readonly run: ReviewRun
  /** 指摘が無いので消すスナップショット。 */
  readonly unusedSnapshots: ReadonlyArray<string>
}

/** 差分レビューで、片側に指摘があれば両側のスナップショットを残す。 */
const keptFiles = (manifest: Manifest, findings: ReadonlyArray<FindingDraft>): ReadonlySet<number> => {
  const withFindings = new Set(findings.map((finding) => finding.fileIndex))
  const kept = new Set(withFindings)
  for (const [at, file] of manifest.files.entries()) {
    if (manifest.kind === "diff" && manifest.files.some((other, otherAt) => other.path === file.path && withFindings.has(otherAt))) {
      kept.add(at)
    }
  }
  return kept
}

const diffPairs = (pairs: ReadonlyArray<ManifestPair>, files: Manifest["files"]): ReadonlyArray<DiffPair> =>
  pairs.map((pair) => {
    const at = (side: "before" | "after"): number | null => {
      const found = files.findIndex((file) => file.path === pair.path && file.side === side)
      return found === -1 ? null : found
    }
    return { path: pair.path, status: pair.status, before: at("before"), after: at("after") }
  })

export interface AssembleInput {
  readonly manifest: Manifest
  /** 検証済みの指摘と、それに振ったUUID。 */
  readonly findings: ReadonlyArray<FindingDraft & { readonly guid: string }>
  readonly endTime: string
  readonly successful: boolean
}

export const assemble = ({ manifest, findings, endTime, successful }: AssembleInput): Assembled => {
  const kept = keptFiles(manifest, findings)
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
      successful,
      targets: manifest.targets,
      criteria: manifest.criteria.map(({ id, name, snapshot }) => ({ id, name, snapshot })),
      artifacts,
      findings: assembled,
      ...(manifest.diff === undefined
        ? {}
        : { diff: { before: manifest.diff.before, after: manifest.diff.after, pairs: diffPairs(manifest.diff.pairs, manifest.files) } })
    },
    unusedSnapshots: manifest.files.filter((_, at) => !kept.has(at)).map((file) => file.snapshot)
  }
}
