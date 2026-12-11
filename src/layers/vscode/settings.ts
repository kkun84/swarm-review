import * as vscode from "vscode"
import { Effect, Layer, Schema } from "effect"
import { normalizePath } from "../../core/paths.ts"
import { Settings } from "../../services/ports.ts"
import { DEFAULT_HISTORY_FOLDER, HistoryFolder } from "../../services/settings.ts"

const isHistoryFolder = Schema.is(HistoryFolder)

const rawHistoryFolder = (folder: vscode.WorkspaceFolder): unknown =>
  vscode.workspace.getConfiguration("swarmReview", folder.uri).get("historyFolder")

export const historyFolderOf = (folder: vscode.WorkspaceFolder): string => {
  const raw = rawHistoryFolder(folder)
  return isHistoryFolder(raw) ? normalizePath(raw) : DEFAULT_HISTORY_FOLDER
}

export const settingsLayer = (folder: vscode.WorkspaceFolder): Layer.Layer<Settings> =>
  Layer.succeed(Settings, {
    read: Effect.gen(function* () {
      const raw = rawHistoryFolder(folder)
      if (!isHistoryFolder(raw)) {
        yield* Effect.logWarning("swarmReview.historyFolder is invalid. Using the default.", folder.name, raw)
      }
      return { historyFolder: historyFolderOf(folder) }
    })
  })
