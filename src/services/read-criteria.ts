import { Effect } from "effect"
import { conflictingCriteria, criterionId, criterionName, findingsFileName, isCriteriaFile } from "../core/criteria.ts"
import { FINDINGS_DIR, type ManifestCriterion } from "../core/manifest.ts"
import { joinPath } from "../core/paths.ts"
import { decodeText, isUtf8 } from "../core/text.ts"
import { InvalidCriteria, NoCriteria } from "./errors.ts"
import { FileStore } from "./ports.ts"
import { walk } from "./walk.ts"

export const readCriteria = Effect.fn("readCriteria")(function* (folder: string, exclude: ReadonlyArray<string>) {
  const store = yield* FileStore
  const paths = (yield* walk(folder, exclude)).files.filter((path) => isCriteriaFile(path))

  if (paths.length === 0) {
    return yield* new NoCriteria({ folder })
  }

  const conflicts = conflictingCriteria(paths.map((path) => criterionId(path)))

  if (conflicts.length > 0) {
    return yield* new InvalidCriteria({ reason: "conflict", paths: conflicts.map((id) => joinPath(folder, id)) })
  }

  const criteria = yield* Effect.forEach(paths, (path) => store.read(joinPath(folder, path)).pipe(Effect.map((bytes) => ({ path, bytes }))))
  const notUtf8 = criteria.filter(({ bytes }) => !isUtf8(bytes)).map(({ path }) => joinPath(folder, path))

  if (notUtf8.length > 0) {
    return yield* new InvalidCriteria({ reason: "notUtf8", paths: notUtf8 })
  }

  return criteria.map(({ path, bytes }) => {
    const id = criterionId(path)

    return {
      bytes,
      criterion: {
        id,
        name: criterionName(decodeText(bytes, "utf-8"), id),
        snapshot: joinPath("criteria", path),
        findings: joinPath(FINDINGS_DIR, findingsFileName(id))
      } satisfies ManifestCriterion
    }
  })
})
