import { Schema } from "effect"
import { isSafeRelativePath, normalizePath } from "../core/paths.ts"

/** 履歴ルートの既定値。スキルの書き出しスクリプトの既定値と同じ。 */
export const DEFAULT_HISTORY_FOLDER = ".review-history"

export interface ViewerSettings {
  /** ワークスペースからの相対パス。 */
  readonly historyFolder: string
}

/** ワークスペースの中を指す、空でない相対パス。 */
export const HistoryFolder = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value: string) =>
      isSafeRelativePath(normalizePath(value)) ? undefined : "must be a relative folder inside the workspace"
    )
  )
)
