import type { DiffSpec } from "./diff-spec.ts"
import type { FindingDraft } from "./findings.ts"
import { DIFF_FILE, type Manifest } from "./manifest.ts"
import { joinPath } from "./paths.ts"
import { diffPair, pairWithAfter, type DiffInfo, type DiffPair, type DiffSide, type Finding, type ReviewRun } from "./review-run.ts"

export interface ArtifactLocation {
  readonly side: DiffSide | undefined
  readonly path: string
}

export interface ArtifactNeed {
  readonly location: ArtifactLocation
  readonly file: string
  readonly sources: ReadonlyArray<string>
}

export interface LoadedArtifact extends ArtifactNeed {
  readonly contents: string
}

export interface ArtifactPlan {
  readonly needs: ReadonlyArray<ArtifactNeed>
  readonly findingAt: ReadonlyArray<number>
  readonly pairs: ReadonlyArray<DiffPair>
}

export type Subject =
  | { readonly kind: "paths"; readonly targets: ReadonlyArray<string> }
  | { readonly kind: "diff"; readonly spec: DiffSpec }

const rootOf = (subject: Subject, side: DiffSide | undefined): string =>
  subject.kind === "diff" && side !== undefined ? subject.spec.folders[side] : ""

const keyOf = (location: ArtifactLocation): string => `${location.side ?? ""}/${location.path}`

export const planArtifacts = (subject: Subject, drafts: ReadonlyArray<FindingDraft>): ArtifactPlan => {
  const changeList = subject.kind === "diff" ? subject.spec.changes : []
  const needs = new Map<string, { readonly location: ArtifactLocation; readonly sources: Array<string> }>()

  const need = (location: ArtifactLocation, source: string): string => {
    const key = keyOf(location)
    const found = needs.get(key) ?? { location, sources: [] }
    found.sources.push(source)
    needs.set(key, found)

    return key
  }

  const changes = new Set<number>()

  const findingKeys = drafts.map((draft) => {
    const key = need(draft.location, draft.source)
    const at = pairWithAfter(changeList, draft.location.path)

    if (at !== undefined) changes.add(at)

    return key
  })

  const changeKeys = [...changes].flatMap((at) => {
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
  const indexOf = new Map(ordered.map((key, at) => [key, at]))
  const position = (key: string | null): number | null => (key === null ? null : (indexOf.get(key) ?? null))

  return {
    needs: ordered.flatMap((key) => {
      const found = needs.get(key)

      return found === undefined
        ? []
        : [
            {
              location: found.location,
              file: joinPath(rootOf(subject, found.location.side), found.location.path),
              sources: found.sources
            }
          ]
    }),
    findingAt: findingKeys.map((key) => indexOf.get(key) ?? 0),
    pairs: changeKeys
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
  readonly plan: ArtifactPlan
  readonly loaded: ReadonlyArray<LoadedArtifact>
  readonly findings: ReadonlyArray<FindingDraft & { readonly guid: string }>
  readonly help: ReadonlyMap<string, string>
  readonly endTime: string
  readonly missing: ReadonlyArray<string>
}

const diffInfo = ({ before, after }: DiffSpec, pairs: ReadonlyArray<DiffPair>): DiffInfo => ({ before, after, pairs })

export const assemble = ({ manifest, subject, plan, loaded, findings, help, endTime, missing }: AssembleInput): ReviewRun => {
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
    artifacts: loaded.map(({ location, contents }) => ({ side: location.side, path: location.path, contents })),
    findings: assembled
  }

  return subject.kind === "diff"
    ? { ...record, kind: "diff", diff: diffInfo(subject.spec, plan.pairs) }
    : { ...record, kind: "paths", targets: [...new Set(subject.targets)].toSorted() }
}
