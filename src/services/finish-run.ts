import { DateTime, Effect } from "effect"
import { assemble, planArtifacts, type LoadedArtifact, type ArtifactNeed } from "../core/assemble.ts"
import { joinPath } from "../core/paths.ts"
import { renderSarif, resultFile } from "../core/review-run.ts"
import { uuidFromBytes } from "../core/run-id.ts"
import { decodeText, isBinary } from "../core/text.ts"
import { InvalidFindings, MissingFindings, type FinishError } from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"
import { readAllFindings, readManifest, readSubject, stateName } from "./run-state.ts"

export interface FinishOptions {
  readonly workDirectory: string
  readonly partial: boolean
}

export interface FinishResult {
  readonly resultFile: string
  readonly successful: boolean
  readonly findings: number
  readonly missing: ReadonlyArray<string>
}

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
        : { loaded: [{ ...need, contents: decodeText(bytes) }], problems: [] }
    ),
    Effect.catchTag("FileAccessFailed", (error) =>
      Effect.succeed(problemAt(`${where}をファイルとして読めません(${need.file}): ${error.detail}`))
    )
  )
})

export const finishRun = Effect.fn("finishRun")(function* (options: FinishOptions) {
  const store = yield* FileStore
  const { workDirectory } = options
  const manifest = yield* readManifest(workDirectory)
  const { subject, errors: subjectErrors } = yield* readSubject(workDirectory, manifest)
  const { findings, missing, errors } = yield* readAllFindings(workDirectory, manifest)
  const reported = options.partial ? [] : missing

  if (subject === undefined || subjectErrors.length > 0 || errors.length > 0) {
    return yield* new InvalidFindings({ errors: [...subjectErrors, ...errors], missing: reported })
  }

  if (missing.length > 0 && !options.partial) {
    return yield* new MissingFindings({ criteria: missing })
  }

  const plan = planArtifacts(subject, findings)
  const loaded = yield* Effect.forEach(plan.needs, (need) => loadNeed(need))
  const problems = loaded.flatMap((item) => item.problems)

  if (problems.length > 0) {
    return yield* new InvalidFindings({ errors: problems, missing: [] })
  }

  const entropy = yield* Entropy

  const withGuids = yield* Effect.forEach(findings, (finding) =>
    entropy.bytes(16).pipe(Effect.map((bytes) => Object.assign({ guid: uuidFromBytes(bytes) }, finding)))
  )

  const help = new Map(
    yield* Effect.forEach(manifest.criteria, (criterion) =>
      store.read(joinPath(workDirectory, criterion.snapshot)).pipe(Effect.map((bytes) => [criterion.id, decodeText(bytes)] as const))
    )
  )

  const endTime = DateTime.formatIso(yield* DateTime.now)
  const artifacts = loaded.flatMap((item) => item.loaded)
  const run = assemble({ manifest, subject, plan, loaded: artifacts, findings: withGuids, help, endTime, missing })

  const file = resultFile(manifest.historyFolder, manifest.runId)
  const temporary = `${file}.tmp`
  yield* store.write(temporary, new TextEncoder().encode(renderSarif(run)))
  yield* store.rename(temporary, file)
  yield* store.remove(workDirectory)

  return { resultFile: file, successful: run.successful, findings: findings.length, missing } satisfies FinishResult
}) satisfies (options: FinishOptions) => Effect.Effect<FinishResult, FinishError, FileStore | Entropy>
