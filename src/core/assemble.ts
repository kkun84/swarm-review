import type { DiffSpec } from "./diff-spec.ts"
import type { FileLocation, FindingDraft } from "./findings.ts"
import { DIFF_FILE, type Manifest } from "./manifest.ts"
import { joinPath } from "./paths.ts"
import { diffPair, pairOwning, snapshotPath, type DiffPair, type DiffSide, type Finding, type ReviewRun } from "./review-run.ts"

export interface SnapshotNeed {
  readonly location: FileLocation
  readonly file: string
  readonly snapshot: string
  readonly sources: ReadonlyArray<string>
}

export interface SnapshotPlan {
  readonly needs: ReadonlyArray<SnapshotNeed>
  readonly findingAt: ReadonlyArray<number>
  readonly pairs: ReadonlyArray<DiffPair>
}

export type Subject =
  | { readonly kind: "paths"; readonly targets: ReadonlyArray<string> }
  | { readonly kind: "diff"; readonly spec: DiffSpec }

const rootOf = (subject: Subject, side: DiffSide | undefined): string =>
  subject.kind === "diff" && side !== undefined ? subject.spec[side].path : ""

export const planSnapshots = (subject: Subject, drafts: ReadonlyArray<FindingDraft>): SnapshotPlan => {
  const changeList = subject.kind === "diff" ? subject.spec.changes : []
  const needs = new Map<string, { readonly location: FileLocation; readonly sources: Array<string> }>()
  const need = (location: FileLocation, source: string): string => {
    const snapshot = snapshotPath(location.side, location.path)
    const found = needs.get(snapshot) ?? { location, sources: [] }
    if (!found.sources.includes(source)) found.sources.push(source)
    needs.set(snapshot, found)
    return snapshot
  }
  const changes = new Set<number>()
  const findingSnapshots = drafts.map((draft) => {
    const snapshot = need(draft.location, draft.source)
    const at = draft.location.side === undefined ? undefined : pairOwning(changeList, draft.location.side, draft.location.path)
    if (at !== undefined) changes.add(at)
    return snapshot
  })
  const changeSnapshots = [...changes]
    .toSorted((left, right) => left - right)
    .flatMap((at) => {
      const change = changeList[at]
      const source = `${DIFF_FILE}: changes[${at}]`
      return change === undefined
        ? []
        : [
            {
              status: change.status,
              before: change.before === null ? null : need({ side: "before", path: change.before }, source),
              after: change.after === null ? null : need({ side: "after", path: change.after }, source)
            }
          ]
    })
  const ordered = [...needs.keys()].toSorted()
  const indexOf = new Map(ordered.map((snapshot, at) => [snapshot, at]))
  const position = (snapshot: string | null): number | null => (snapshot === null ? null : (indexOf.get(snapshot) ?? null))
  return {
    needs: ordered.flatMap((snapshot) => {
      const found = needs.get(snapshot)
      return found === undefined
        ? []
        : [
            {
              location: found.location,
              file: joinPath(rootOf(subject, found.location.side), found.location.path),
              snapshot,
              sources: found.sources
            }
          ]
    }),
    findingAt: findingSnapshots.map((snapshot) => indexOf.get(snapshot) ?? 0),
    pairs: changeSnapshots.flatMap((change) => {
      const pair = diffPair(change.status, position(change.before), position(change.after))
      return pair === undefined ? [] : [pair]
    })
  }
}

export interface AssembleInput {
  readonly manifest: Manifest
  readonly subject: Subject
  readonly plan: SnapshotPlan
  readonly encodings: ReadonlyArray<string>
  readonly findings: ReadonlyArray<FindingDraft & { readonly guid: string }>
  readonly endTime: string
  readonly missing: ReadonlyArray<string>
}

export const assemble = ({ manifest, subject, plan, encodings, findings, endTime, missing }: AssembleInput): ReviewRun => {
  const assembled: ReadonlyArray<Finding> = findings.map((finding, at) => ({
    guid: finding.guid,
    criterionId: finding.criterionId,
    level: finding.level,
    message: finding.message,
    artifactIndex: plan.findingAt[at] ?? 0,
    region: finding.region
  }))
  const record = {
    tool: manifest.tool,
    startTime: manifest.startTime,
    endTime,
    successful: missing.length === 0,
    criteria: manifest.criteria.map(({ id, name, snapshot }) => ({ id, name, snapshot, completed: !missing.includes(id) })),
    artifacts: plan.needs.map((need, at) => ({ uri: need.snapshot, originalPath: need.location.path, encoding: encodings[at] ?? "utf-8" })),
    findings: assembled
  }
  return subject.kind === "diff"
    ? { ...record, kind: "diff", diff: { before: subject.spec.before, after: subject.spec.after, pairs: plan.pairs } }
    : { ...record, kind: "paths", targets: subject.targets }
}
