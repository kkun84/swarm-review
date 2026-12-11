import * as vscode from "vscode"
import { Match } from "effect"
import type { CommandError } from "../../services/errors.ts"

/** コマンドのエラーを、利用者に見せる翻訳済みの文言にする。 */
export const errorMessage = Match.type<CommandError>().pipe(
  Match.tagsExhaustive({
    NoWorkspaceFolder: () => vscode.l10n.t("Open a folder to see the review history."),
    FileAccessFailed: (error) => vscode.l10n.t("Could not access {0}.", error.path),
    InvalidCommandArguments: () => vscode.l10n.t("Invalid arguments for this command."),
    UnexpectedFailure: () => vscode.l10n.t("The command failed. See the log for details.")
  })
)
