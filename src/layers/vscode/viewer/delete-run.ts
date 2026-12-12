import * as vscode from "vscode"
import { Effect } from "effect"
import type { FileAccessFailed, NoWorkspaceFolder, NotARun } from "../../../services/errors.ts"
import { checkRun, deleteRun } from "../../../services/history.ts"
import { inFolder } from "../workspace.ts"

const confirm = (message: string, action: string): Effect.Effect<boolean> =>
  Effect.promise(() => Promise.resolve(vscode.window.showWarningMessage(message, { modal: true }, action))).pipe(
    Effect.map((answer) => answer === action)
  )

export const confirmAndDeleteRun = (
  folder: string,
  run: { readonly directory: string; readonly id: string }
): Effect.Effect<boolean, FileAccessFailed | NoWorkspaceFolder | NotARun> =>
  inFolder(folder)(
    Effect.gen(function* () {
      yield* checkRun(run.directory)

      if (!(yield* confirm(vscode.l10n.t("Delete the review {0}? It is moved to the trash.", run.id), vscode.l10n.t("Delete")))) {
        return false
      }

      const trashed = yield* deleteRun(run.directory, { trash: true }).pipe(
        Effect.as(true),
        Effect.catchTag("FileAccessFailed", (error) =>
          Effect.logWarning("Could not move the review to the trash", error.detail).pipe(Effect.as(false))
        )
      )

      if (trashed) {
        return true
      }

      const permanently = vscode.l10n.t("Delete Permanently")

      if (!(yield* confirm(vscode.l10n.t("The review {0} could not be moved to the trash. Delete it permanently?", run.id), permanently))) {
        return false
      }

      yield* deleteRun(run.directory, { trash: false })

      return true
    })
  )
