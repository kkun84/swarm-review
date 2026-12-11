import { Clock, Effect } from "effect"
import { assemble } from "../core/assemble.ts"
import { parseFindings, type FindingDraft } from "../core/findings.ts"
import { MANIFEST_FILE, parseManifest, WORK_DIR, type Manifest } from "../core/manifest.ts"
import { isSafeRelativePath, joinPath, normalizePath } from "../core/paths.ts"
import { renderSarif, RESULTS_FILE } from "../core/review-run.ts"
import { uuidFromBytes } from "../core/run-id.ts"
import { decodeText } from "../core/text.ts"
import { InvalidFindings, InvalidManifest, MissingFindings, type FinishError } from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"

export interface FinishOptions {
  readonly runDirectory: string
  readonly partial: boolean
}

export interface FinishResult {
  readonly runDirectory: string
  readonly successful: boolean
  readonly findings: number
  readonly missing: ReadonlyArray<string>
}

const readManifest = Effect.fn("readManifest")(function* (runDirectory: string) {
  const store = yield* FileStore
  if (!isSafeRelativePath(runDirectory)) {
    return yield* new InvalidManifest({ runDirectory, detail: "ワークスペースの中の相対パスではありません" })
  }
  const bytes = yield* store
    .read(joinPath(runDirectory, MANIFEST_FILE))
    .pipe(Effect.catchTag("FileAccessFailed", (error) => Effect.fail(new InvalidManifest({ runDirectory, detail: error.detail }))))
  const parsed = parseManifest(decodeText(bytes, "utf-8"))
  return parsed.ok ? parsed.manifest : yield* new InvalidManifest({ runDirectory, detail: parsed.reason })
})

const readAllFindings = Effect.fn("readAllFindings")(function* (runDirectory: string, manifest: Manifest) {
  const store = yield* FileStore
  const findings: Array<FindingDraft> = []
  const missing: Array<string> = []
  const errors: Array<string> = []
  for (const criterion of manifest.criteria) {
    const path = joinPath(runDirectory, criterion.findings)
    if (!(yield* store.exists(path))) {
      missing.push(criterion.id)
      continue
    }
    const result = parseFindings(manifest, criterion, decodeText(yield* store.read(path), "utf-8"))
    if (result.ok) {
      findings.push(...result.findings)
    } else {
      errors.push(...result.errors.map((error) => `${criterion.findings}: ${error}`))
    }
  }
  return { findings, missing, errors }
})

export const finishRun = Effect.fn("finishRun")(function* (options: FinishOptions) {
  const store = yield* FileStore
  const runDirectory = normalizePath(options.runDirectory)
  const manifest = yield* readManifest(runDirectory)
  const { findings, missing, errors } = yield* readAllFindings(runDirectory, manifest)
  if (errors.length > 0) {
    return yield* new InvalidFindings({ errors, missing: options.partial ? [] : missing })
  }
  if (missing.length > 0 && !options.partial) {
    return yield* new MissingFindings({ criteria: missing })
  }

  const entropy = yield* Entropy
  const withGuids = yield* Effect.forEach(findings, (finding) =>
    entropy.bytes(16).pipe(Effect.map((bytes) => ({ ...finding, guid: uuidFromBytes(bytes) })))
  )
  const endTime = new Date(yield* Clock.currentTimeMillis).toISOString()
  const { run, unusedSnapshots } = assemble({ manifest, findings: withGuids, endTime, missing })

  yield* Effect.forEach(unusedSnapshots, (snapshot) => store.remove(joinPath(runDirectory, snapshot)), { discard: true })
  const temporary = joinPath(runDirectory, `${RESULTS_FILE}.tmp`)
  yield* store.write(temporary, new TextEncoder().encode(renderSarif(run)))
  yield* store.rename(temporary, joinPath(runDirectory, RESULTS_FILE))
  yield* store.remove(joinPath(runDirectory, WORK_DIR))
  return { runDirectory, successful: run.successful, findings: findings.length, missing } satisfies FinishResult
}) satisfies (options: FinishOptions) => Effect.Effect<FinishResult, FinishError, FileStore | Entropy>
