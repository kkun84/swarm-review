import { Effect, Result } from "effect"
import { planArtifacts, type ArtifactNeed, type ArtifactPlan, type LoadedArtifact, type Subject } from "../core/assemble.ts"
import { outsideSnapshot, outsideChangedLines, type FindingDraft } from "../core/findings.ts"
import type { Manifest, ManifestCriterion } from "../core/manifest.ts"
import type { DiffSide } from "../core/review-run.ts"
import { decodeText, isBinary } from "../core/text.ts"
import { FileStore } from "./ports.ts"
import { readFindings, readSubject, STATE_NAMES } from "./run-state.ts"

const stateName = (side: DiffSide | undefined): string => (side === undefined ? "ワークスペース" : STATE_NAMES[side])

interface Loaded {
  readonly loaded: ReadonlyArray<LoadedArtifact>
  readonly problems: ReadonlyArray<string>
}

const loadNeed = Effect.fn("loadNeed")(function* (need: ArtifactNeed) {
  const store = yield* FileStore
  const where = `${stateName(need.location.side)}の${need.location.path}`
  const problemAt = (text: string): Loaded => ({ loaded: [], problems: need.sources.map((source) => `${source}: ${text}`) })

  if (!(yield* store.exists(need.file))) {
    return problemAt(`${where}がありません(${need.file})`)
  }

  return yield* store.read(need.file).pipe(
    Effect.map((bytes): Loaded =>
      isBinary(bytes)
        ? problemAt(`${where}はバイナリなので、スナップショットを取れません`)
        : Result.match(decodeText(bytes), {
            onSuccess: (contents) => ({ loaded: [{ ...need, contents }], problems: [] }),
            onFailure: (reason) => problemAt(`${where}に${reason}`)
          })
    ),
    Effect.catchTag("FileAccessFailed", (error) =>
      Effect.succeed(problemAt(`${where}をファイルとして読めません(${need.file}): ${error.detail}`))
    )
  )
})

type Inspection =
  | { readonly ok: false; readonly errors: ReadonlyArray<string>; readonly missing: ReadonlyArray<string> }
  | {
      readonly ok: true
      readonly subject: Subject
      readonly findings: ReadonlyArray<FindingDraft>
      readonly missing: ReadonlyArray<string>
      readonly plan: ArtifactPlan
      readonly loaded: ReadonlyArray<LoadedArtifact>
    }

export const inspectRun = Effect.fn("inspectRun")(function* (
  workDirectory: string,
  manifest: Manifest,
  criteria: ReadonlyArray<ManifestCriterion>
) {
  const { subject, changedLines, errors: subjectErrors } = yield* readSubject(workDirectory, manifest)
  const { findings, missing, errors } = yield* readFindings(workDirectory, manifest, criteria)
  const outside = changedLines === undefined ? [] : findings.flatMap((finding) => outsideChangedLines(changedLines, finding))
  const found = [...subjectErrors, ...errors, ...outside]

  if (subject === undefined || found.length > 0) {
    return { ok: false, errors: found, missing } satisfies Inspection
  }

  const plan = planArtifacts(subject, findings)
  const loads = yield* Effect.forEach(plan.needs, (need) => loadNeed(need))
  const problems = loads.flatMap((item) => item.problems)

  if (problems.length > 0) {
    return { ok: false, errors: problems, missing } satisfies Inspection
  }

  const loaded = loads.flatMap((item) => item.loaded)
  const outsideFiles = findings.flatMap((finding, at) => outsideSnapshot(finding, loaded[plan.findingAt[at] ?? 0]?.contents ?? ""))

  if (outsideFiles.length > 0) {
    return { ok: false, errors: outsideFiles, missing } satisfies Inspection
  }

  return { ok: true, subject, findings, missing, plan, loaded } satisfies Inspection
})
