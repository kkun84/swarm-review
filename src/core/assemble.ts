import type { DiffSpec } from "./diff-spec.ts"
import type { FindingDraft } from "./findings.ts"
import { CHANGES_FILE, type Manifest } from "./manifest.ts"
import { joinPath } from "./paths.ts"
import { Result } from "effect"
import {
  diffPair,
  pairWithAfter,
  reviewRun,
  sortChanges,
  type CriterionDocument,
  type DiffInfo,
  type DiffPair,
  type DiffSide,
  type Finding,
  type ReviewRun,
  type Rule,
  type RunProblems,
  type Target
} from "./review-run.ts"
import { UUID_BYTES, uuidsFromBytes } from "./uuid.ts"

interface ArtifactLocation {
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
  | { readonly kind: "paths"; readonly targets: ReadonlyArray<Target> }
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
    const source = `${CHANGES_FILE}: changes[${at}]`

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

interface RuleSource {
  readonly rule: Rule
  readonly document: CriterionDocument
}

export const guidBytesFor = (findings: number): number => UUID_BYTES * (findings + 1)

interface AssembleInput {
  readonly manifest: Manifest
  readonly criteria: ReadonlyArray<RuleSource>
  readonly subject: Subject
  readonly plan: ArtifactPlan
  readonly loaded: ReadonlyArray<LoadedArtifact>
  readonly findings: ReadonlyArray<FindingDraft>
  readonly guidBytes: ReadonlyArray<number>
  readonly endTime: string
  readonly missing: ReadonlyArray<string>
  readonly files: ReadonlyArray<string>
}

const diffInfo = ({ before, after, changes }: DiffSpec, pairs: ReadonlyArray<DiffPair>): DiffInfo => ({
  before,
  after,
  changes: sortChanges(changes),
  pairs
})

export const assemble = ({
  manifest,
  criteria,
  subject,
  plan,
  loaded,
  findings,
  guidBytes,
  endTime,
  missing,
  files
}: AssembleInput): Result.Result<ReviewRun, RunProblems> => {
  const [runGuid = "", ...guids] = uuidsFromBytes(guidBytes, findings.length + 1)

  const assembled: ReadonlyArray<Finding> = findings.map((finding, at) => ({
    guid: guids[at] ?? "",
    ruleId: finding.ruleId,
    level: finding.level,
    message: finding.message,
    artifactIndex: plan.findingAt[at] ?? 0,
    region: finding.region,
    ...(finding.fix === undefined ? {} : { fix: finding.fix }),
    replies: []
  }))

  const record = {
    guid: runGuid,
    tool: manifest.tool,
    startTime: manifest.startTime,
    endTime,
    successful: missing.length === 0,
    rules: criteria.map(({ rule }) => rule),
    criteria: {
      folder: manifest.criteriaFolder,
      documents: criteria.map(({ document }) => document),
      unfinished: criteria.flatMap(({ rule }) => (missing.includes(rule.id) ? [rule.id] : []))
    },
    artifacts: loaded.map(({ location, contents }) => ({ side: location.side, path: location.path, contents })),
    findings: assembled
  }

  return reviewRun(
    subject.kind === "diff"
      ? { ...record, kind: "diff", diff: diffInfo(subject.spec, plan.pairs) }
      : { ...record, kind: "paths", targets: subject.targets, files: [...new Set(files)].toSorted() }
  )
}
