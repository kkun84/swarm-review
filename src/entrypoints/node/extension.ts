import type * as vscode from "vscode"
import { activate as activateShared } from "../shared/extension.ts"

export const activate = (context: vscode.ExtensionContext): void => {
  activateShared(context)
}
