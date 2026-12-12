import { Effect } from "effect"
import type { Subject } from "../core/assemble.ts"
import { parseDiffSpec, type DiffSpec } from "../core/diff-spec.ts"
import { parseFindings, type FindingDraft } from "../core/findings.ts"
import { DIFF_FILE, MANIFEST_FILE, parseManifest, WORK_DIR, type Manifest } from "../core/manifest.ts"
import { joinPath } from "../core/paths.ts"
import type { DiffSide } from "../core/review-run.ts"
import { decodeText } from "../core/text.ts"
import { InvalidManifest } from "./errors.ts"
import { FileStore } from "./ports.ts"

const STATE_NAMES = { before: "変更前の状態", after: "変更後の状態" } as const

export const stateName = (side: DiffSide | undefined): string => (side === undefined ? "ワークスペース" : STATE_NAMES[side])

export const readManifest = Effect.fn("readManifest")(function* (runDirectory: string) {
  const store = yield* FileStore

  const bytes = yield* store
    .read(joinPath(runDirectory, MANIFEST_FILE))
    .pipe(Effect.catchTag("FileAccessFailed", (error) => Effect.fail(new InvalidManifest({ runDirectory, detail: error.detail }))))

  const parsed = parseManifest(decodeText(bytes))

  return parsed.ok ? parsed.manifest : yield* new InvalidManifest({ runDirectory, detail: parsed.reason })
})

export const readSubject = Effect.fn("readSubject")(function* (runDirectory: string, manifest: Manifest) {
  if (manifest.kind === "paths") {
    return { subject: { kind: "paths", targets: manifest.targets } satisfies Subject, errors: [] }
  }

  const store = yield* FileStore
  const path = joinPath(runDirectory, DIFF_FILE)

  if (!(yield* store.exists(path))) {
    return { subject: undefined, errors: [`${DIFF_FILE}: ありません。比べる2つの状態と、変更の一覧を書いてください`] }
  }

  const parsed = parseDiffSpec(decodeText(yield* store.read(path)), joinPath(runDirectory, WORK_DIR))

  if (!parsed.ok) {
    return { subject: undefined, errors: parsed.errors.map((error) => `${DIFF_FILE}: ${error}`) }
  }

  return { subject: { kind: "diff", spec: parsed.spec } satisfies Subject, errors: yield* missingChanges(parsed.spec) }
})

const missingChanges = Effect.fn("missingChanges")(function* (spec: DiffSpec) {
  const store = yield* FileStore

  const checks = spec.changes.flatMap((change, at) =>
    (["before", "after"] as const).flatMap((side) => {
      const path = change[side]

      return path === null ? [] : [{ side, path, at }]
    })
  )

  const missing = yield* Effect.filter(checks, ({ side, path }) =>
    Effect.map(store.exists(joinPath(spec[side].path, path)), (exists) => !exists)
  )

  return missing.map(({ side, path, at }) => `${DIFF_FILE}: changes[${at}].${side}: ${STATE_NAMES[side]}にありません(${path})`)
})

export const readAllFindings = Effect.fn("readAllFindings")(function* (runDirectory: string, manifest: Manifest) {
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

    const result = parseFindings(manifest, criterion, decodeText(yield* store.read(path)))

    if (result.ok) {
      findings.push(...result.findings)
    } else {
      errors.push(...result.errors.map((error) => `${criterion.findings}: ${error}`))
    }
  }

  return { findings, missing, errors }
})
