import type { DiffSpec } from "./diff-spec.ts"
import type { FindingDraft } from "./findings.ts"
import { DIFF_FILE, type Manifest } from "./manifest.ts"
import { joinPath } from "./paths.ts"
import {
  diffPair,
  pairWithAfter,
  snapshotPath,
  type DiffInfo,
  type DiffPair,
  type DiffSide,
  type Finding,
  type ReviewRun
} from "./review-run.ts"

export interface SnapshotLocation {
  readonly side: DiffSide | undefined
  readonly path: string
}

export interface SnapshotNeed {
  readonly location: SnapshotLocation
  readonly file: string
  readonly snapshot: string
  readonly sources: ReadonlyArray<string>
}

export interface LoadedSnapshot extends SnapshotNeed {
  readonly text: string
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
  const needs = new Map<string, { readonly location: SnapshotLocation; readonly sources: Array<string> }>()

  const need = (location: SnapshotLocation, source: string): string => {
    const snapshot = snapshotPath(location.side, location.path)
    const found = needs.get(snapshot) ?? { location, sources: [] }
    found.sources.push(source)
    needs.set(snapshot, found)

    return snapshot
  }

  const changes = new Set<number>()

  const findingSnapshots = drafts.map((draft) => {
    const snapshot = need(draft.location, draft.source)
    const at = pairWithAfter(changeList, draft.location.path)

    if (at !== undefined) changes.add(at)

    return snapshot
  })

  const changeSnapshots = [...changes].flatMap((at) => {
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
    pairs: changeSnapshots
      .flatMap((change) => {
        const pair = diffPair(change.status, position(change.before), position(change.after))

        return pair === undefined ? [] : [pair]
      })
      .toSorted((a, b) => (a.after ?? 0) - (b.after ?? 0))
  }
}

export interface AssembleInput {
  readonly manifest: Manifest
  readonly subject: Subject
  readonly plan: SnapshotPlan
  readonly snapshots: ReadonlyArray<LoadedSnapshot>
  readonly findings: ReadonlyArray<FindingDraft & { readonly guid: string }>
  readonly help: ReadonlyMap<string, string>
  readonly endTime: string
  readonly missing: ReadonlyArray<string>
}

const diffInfo = ({ changes: _changes, ...states }: DiffSpec, pairs: ReadonlyArray<DiffPair>): DiffInfo => ({ ...states, pairs })

export const assemble = ({ manifest, subject, plan, snapshots, findings, help, endTime, missing }: AssembleInput): ReviewRun => {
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
    criteria: manifest.criteria.map(({ id, name }) => ({ id, name, help: help.get(id) ?? "", completed: !missing.includes(id) })),
    artifacts: snapshots.map((snapshot) => ({ side: snapshot.location.side, path: snapshot.location.path, contents: snapshot.text })),
    findings: assembled
  }

  return subject.kind === "diff"
    ? { ...record, kind: "diff", diff: diffInfo(subject.spec, plan.pairs) }
    : { ...record, kind: "paths", targets: [...new Set(subject.targets)].toSorted() }
}
