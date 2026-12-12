import * as vscode from "vscode"
import { Effect, Layer, Result, Schema } from "effect"
import { normalizePath } from "../../core/paths.ts"
import { Settings } from "../../services/ports.ts"
import { DEFAULT_HISTORY_FOLDER, HistoryFolder } from "../../services/settings.ts"

const decodeHistoryFolder = Schema.decodeUnknownResult(HistoryFolder)

const configuredHistoryFolder = (folder: vscode.WorkspaceFolder): Result.Result<string, Schema.SchemaError> =>
  decodeHistoryFolder(vscode.workspace.getConfiguration("swarmReview", folder.uri).get("historyFolder"))

export const historyFolderOf = (folder: vscode.WorkspaceFolder): string =>
  Result.match(configuredHistoryFolder(folder), { onSuccess: normalizePath, onFailure: () => DEFAULT_HISTORY_FOLDER })

export const settingsLayer = (folder: vscode.WorkspaceFolder): Layer.Layer<Settings> =>
  Layer.succeed(Settings, {
    read: Effect.gen(function* () {
      const configured = configuredHistoryFolder(folder)

      if (Result.isFailure(configured)) {
        yield* Effect.logWarning("swarmReview.historyFolder is invalid. Using the default.", folder.name, configured.failure.message)
      }

      return { historyFolder: historyFolderOf(folder) }
    })
  })
