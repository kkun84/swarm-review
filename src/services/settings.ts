import { Schema } from "effect"
import { isSafeRelativePath, normalizePath } from "../core/paths.ts"

export const DEFAULT_HISTORY_FOLDER = ".review-history"

export interface ViewerSettings {
  readonly historyFolder: string
}

export const HistoryFolder = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value: string) =>
      isSafeRelativePath(normalizePath(value)) ? undefined : "must be a relative folder inside the workspace"
    )
  )
)
