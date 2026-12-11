import * as vscode from "vscode"
import { Match } from "effect"
import type { CommandError } from "../../services/errors.ts"

export const errorMessage = Match.type<CommandError>().pipe(
  Match.tagsExhaustive({
    NoWorkspaceFolder: () => vscode.l10n.t("Open a folder to see the review history."),
    FileAccessFailed: (error) => vscode.l10n.t("Could not access {0}.", error.path),
    NotARun: (error) => vscode.l10n.t("{0} is not a review in the history folder.", error.directory),
    InvalidCommandArguments: () => vscode.l10n.t("Invalid arguments for this command."),
    UnexpectedFailure: () => vscode.l10n.t("The command failed. See the log for details.")
  })
)
