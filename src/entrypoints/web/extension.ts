import type * as vscode from "vscode"
import { activate as activateShared, deactivate as deactivateShared } from "../shared/extension.ts"

export const activate = (context: vscode.ExtensionContext): void => {
  activateShared(context)
}

export const deactivate = (): Promise<void> | undefined => deactivateShared()
