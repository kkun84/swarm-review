import { Effect } from "effect"
import { conflictingCriteria, criterionId, criterionName, findingsFileName, isCriteriaFile } from "../core/criteria.ts"
import { CRITERIA_DIR, FINDINGS_DIR, type ManifestCriterion } from "../core/manifest.ts"
import { joinPath } from "../core/paths.ts"
import { decodeText } from "../core/text.ts"
import { InvalidCriteria, NoCriteria } from "./errors.ts"
import { FileStore } from "./ports.ts"
import { walk } from "./walk.ts"

export const readCriteria = Effect.fn("readCriteria")(function* (folder: string, exclude: ReadonlyArray<string>) {
  const store = yield* FileStore
  const paths = (yield* walk(folder, exclude)).filter((path) => isCriteriaFile(path))

  if (paths.length === 0) {
    return yield* new NoCriteria({ folder })
  }

  const conflicts = conflictingCriteria(paths.map((path) => criterionId(path)))

  if (conflicts.length > 0) {
    return yield* new InvalidCriteria({ paths: conflicts.map((id) => joinPath(folder, id)) })
  }

  const criteria = yield* Effect.forEach(paths, (path) => store.read(joinPath(folder, path)).pipe(Effect.map((bytes) => ({ path, bytes }))))

  return criteria.map(({ path, bytes }) => {
    const id = criterionId(path)

    return {
      bytes,
      criterion: {
        id,
        name: criterionName(decodeText(bytes), id),
        snapshot: joinPath(CRITERIA_DIR, path),
        findings: joinPath(FINDINGS_DIR, findingsFileName(id))
      } satisfies ManifestCriterion
    }
  })
})
