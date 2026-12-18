import { Effect, Result } from "effect"
import type { Subject } from "../core/assemble.ts"
import { parseDiffSpec, type DiffSpec } from "../core/diff-spec.ts"
import { parseFindings, type FindingDraft } from "../core/findings.ts"
import { CHANGES_FILE, DIFF_FILE, MANIFEST_FILE, parseManifest, type Manifest, type ManifestCriterion } from "../core/manifest.ts"
import { parsePatch } from "../core/patch.ts"
import { joinPath } from "../core/paths.ts"
import { decodeText } from "../core/text.ts"
import { InvalidManifest } from "./errors.ts"
import { FileStore } from "./ports.ts"

export const STATE_NAMES = { before: "変更前の状態", after: "変更後の状態" } as const

export const readManifest = Effect.fn("readManifest")(function* (workDirectory: string) {
  const store = yield* FileStore

  const bytes = yield* store
    .read(joinPath(workDirectory, MANIFEST_FILE))
    .pipe(Effect.catchTag("FileAccessFailed", (error) => Effect.fail(new InvalidManifest({ workDirectory, detail: error.detail }))))

  const parsed = Result.match(decodeText(bytes), {
    onSuccess: parseManifest,
    onFailure: (reason) => ({ ok: false, reason: `${MANIFEST_FILE}: ${reason}` }) as const
  })

  return parsed.ok ? parsed.manifest : yield* new InvalidManifest({ workDirectory, detail: parsed.reason })
})

const readWorkFile = Effect.fn("readWorkFile")(function* (workDirectory: string, name: string) {
  const store = yield* FileStore
  const path = joinPath(workDirectory, name)

  return (yield* store.exists(path)) ? decodeText(yield* store.read(path)) : undefined
})

const parseWorkFile = <A>(
  name: string,
  text: Result.Result<string, string> | undefined,
  parse: (text: string) => A
): A | { readonly ok: false; readonly errors: ReadonlyArray<string> } | undefined =>
  text === undefined
    ? undefined
    : Result.match(text, { onSuccess: parse, onFailure: (reason) => ({ ok: false, errors: [`${name}: ${reason}`] }) })

const missingChanges = Effect.fn("missingChanges")(function* (spec: DiffSpec) {
  const store = yield* FileStore

  const checks = spec.changes.flatMap((change, at) =>
    (["before", "after"] as const).flatMap((side) => {
      const path = change[side]

      return path === null ? [] : [{ side, path, at }]
    })
  )

  const missing = yield* Effect.filter(checks, ({ side, path }) =>
    Effect.map(store.exists(joinPath(spec.folders[side], path)), (exists) => !exists)
  )

  return missing.map(({ side, path, at }) => `${CHANGES_FILE}: changes[${at}].${side}: ${STATE_NAMES[side]}にありません(${path})`)
})

const unlistedPaths = (spec: DiffSpec, changed: ReadonlyMap<string, unknown>): ReadonlyArray<string> => {
  const afters = new Set(spec.changes.map((change) => change.after))

  return [...changed.keys()].flatMap((path) =>
    afters.has(path)
      ? []
      : [
          `${DIFF_FILE}: 変更後の${path}が、${CHANGES_FILE}の変更の一覧にありません。差分のパスは、状態のフォルダからの相対パスにしてください`
        ]
  )
}

export const readSubject = Effect.fn("readSubject")(function* (workDirectory: string, manifest: Manifest) {
  if (manifest.kind === "paths") {
    return { subject: { kind: "paths", targets: manifest.targets } satisfies Subject, changedLines: undefined, errors: [] }
  }

  const changesText = yield* readWorkFile(workDirectory, CHANGES_FILE)
  const diffText = yield* readWorkFile(workDirectory, DIFF_FILE)
  const spec = parseWorkFile(CHANGES_FILE, changesText, (text) => parseDiffSpec(text, workDirectory))
  const patch = parseWorkFile(DIFF_FILE, diffText, parsePatch)

  if (spec?.ok !== true || patch?.ok !== true) {
    const errors = [
      ...(spec === undefined ? [`${CHANGES_FILE}: ありません。比べる2つの状態と、変更の一覧を書いてください`] : []),
      ...(spec?.ok === false ? spec.errors.map((error) => `${CHANGES_FILE}: ${error}`) : []),
      ...(patch === undefined ? [`${DIFF_FILE}: ありません。GitかSVNで作った差分を書いてください`] : []),
      ...(patch?.ok === false ? patch.errors.map((error) => `${DIFF_FILE}: ${error}`) : [])
    ]

    return { subject: undefined, changedLines: undefined, errors }
  }

  return {
    subject: { kind: "diff", spec: spec.spec } satisfies Subject,
    changedLines: patch.changed,
    errors: [...unlistedPaths(spec.spec, patch.changed), ...(yield* missingChanges(spec.spec))]
  }
})

export const readFindings = Effect.fn("readFindings")(function* (
  workDirectory: string,
  manifest: Manifest,
  criteria: ReadonlyArray<ManifestCriterion>
) {
  const store = yield* FileStore
  const findings: Array<FindingDraft> = []
  const missing: Array<string> = []
  const errors: Array<string> = []

  for (const criterion of criteria) {
    const path = joinPath(workDirectory, criterion.findings)

    if (!(yield* store.exists(path))) {
      missing.push(criterion.id)
      continue
    }

    const result = Result.match(decodeText(yield* store.read(path)), {
      onSuccess: (text) => parseFindings(manifest, criterion, text),
      onFailure: (reason) => ({ ok: false, errors: [reason] }) as const
    })

    if (result.ok) {
      findings.push(...result.findings)
    } else {
      errors.push(...result.errors.map((error) => `${criterion.findings}: ${error}`))
    }
  }

  return { findings, missing, errors }
})
