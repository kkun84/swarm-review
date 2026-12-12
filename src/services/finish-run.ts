import { DateTime, Effect, Result } from "effect"
import { assemble, planSnapshots, type SnapshotNeed } from "../core/assemble.ts"
import { WORK_DIR } from "../core/manifest.ts"
import { joinPath, normalizePath } from "../core/paths.ts"
import { renderSarif, RESULTS_FILE } from "../core/review-run.ts"
import { uuidFromBytes } from "../core/run-id.ts"
import { isKnownEncoding, textEncoding } from "../core/text.ts"
import { InvalidFindings, MissingFindings, UnknownEncoding, UnsupportedEncoding, type FinishError } from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"
import { readAllFindings, readManifest, readSubject, stateName } from "./run-state.ts"

export interface FinishOptions {
  readonly runDirectory: string
  readonly partial: boolean
  readonly encoding?: string
}

export interface FinishResult {
  readonly runDirectory: string
  readonly successful: boolean
  readonly findings: number
  readonly missing: ReadonlyArray<string>
}

type Loaded =
  | { readonly _tag: "Text"; readonly bytes: Uint8Array; readonly encoding: string }
  | { readonly _tag: "Problem"; readonly problem: string }
  | { readonly _tag: "Undecodable"; readonly path: string }

const loadNeed = Effect.fn("loadNeed")(function* (need: SnapshotNeed, encoding: string | undefined) {
  const store = yield* FileStore
  const where = `${stateName(need.location.side)}の${need.location.path}`
  if (!(yield* store.exists(need.file))) {
    return { _tag: "Problem", problem: `${where}がありません(${need.file})` } satisfies Loaded
  }
  return yield* store.read(need.file).pipe(
    Effect.map((bytes) =>
      Result.match(textEncoding(bytes, encoding), {
        onSuccess: (found): Loaded => ({ _tag: "Text", bytes, encoding: found }),
        onFailure: (problem): Loaded =>
          problem === "binary"
            ? { _tag: "Problem", problem: `${where}はバイナリなので、スナップショットを取れません` }
            : { _tag: "Undecodable", path: need.file }
      })
    ),
    Effect.catchTag("FileAccessFailed", (error) =>
      Effect.succeed<Loaded>({ _tag: "Problem", problem: `${where}をファイルとして読めません(${need.file}): ${error.detail}` })
    )
  )
})

const problemsOf = (needs: ReadonlyArray<SnapshotNeed>, loaded: ReadonlyArray<Loaded>): ReadonlyArray<string> =>
  loaded.flatMap((item, at) => (item._tag === "Problem" ? (needs[at]?.sources ?? []).map((source) => `${source}: ${item.problem}`) : []))

export const finishRun = Effect.fn("finishRun")(function* (options: FinishOptions) {
  const store = yield* FileStore
  if (options.encoding !== undefined && !isKnownEncoding(options.encoding)) {
    return yield* new UnsupportedEncoding({ encoding: options.encoding })
  }
  const runDirectory = normalizePath(options.runDirectory)
  const manifest = yield* readManifest(runDirectory)
  const { subject, errors: subjectErrors } = yield* readSubject(runDirectory, manifest)
  const { findings, missing, errors } = yield* readAllFindings(runDirectory, manifest)
  const reported = options.partial ? [] : missing
  if (subject === undefined || subjectErrors.length > 0 || errors.length > 0) {
    return yield* new InvalidFindings({ errors: [...subjectErrors, ...errors], missing: reported })
  }
  if (missing.length > 0 && !options.partial) {
    return yield* new MissingFindings({ criteria: missing })
  }

  const plan = planSnapshots(subject, findings)
  const loaded = yield* Effect.forEach(plan.needs, (need) => loadNeed(need, options.encoding))
  const problems = problemsOf(plan.needs, loaded)
  if (problems.length > 0) {
    return yield* new InvalidFindings({ errors: problems, missing: [] })
  }
  const undecodable = loaded.flatMap((item) => (item._tag === "Undecodable" ? [item.path] : []))
  if (undecodable.length > 0) {
    return yield* new UnknownEncoding({ paths: undecodable, ...(options.encoding === undefined ? {} : { encoding: options.encoding }) })
  }

  const entropy = yield* Entropy
  const withGuids = yield* Effect.forEach(findings, (finding) =>
    entropy.bytes(16).pipe(Effect.map((bytes) => ({ ...finding, guid: uuidFromBytes(bytes) })))
  )
  const endTime = DateTime.formatIso(yield* DateTime.now)
  const encodings = loaded.map((item) => (item._tag === "Text" ? item.encoding : "utf-8"))
  const run = assemble({ manifest, subject, plan, encodings, findings: withGuids, endTime, missing })

  yield* Effect.forEach(
    plan.needs,
    (need, at) => {
      const item = loaded[at]
      return item?._tag === "Text" ? store.write(joinPath(runDirectory, need.snapshot), item.bytes) : Effect.void
    },
    { discard: true }
  )
  const temporary = joinPath(runDirectory, `${RESULTS_FILE}.tmp`)
  yield* store.write(temporary, new TextEncoder().encode(renderSarif(run)))
  yield* store.rename(temporary, joinPath(runDirectory, RESULTS_FILE))
  yield* store.remove(joinPath(runDirectory, WORK_DIR))
  return { runDirectory, successful: run.successful, findings: findings.length, missing } satisfies FinishResult
}) satisfies (options: FinishOptions) => Effect.Effect<FinishResult, FinishError, FileStore | Entropy>
