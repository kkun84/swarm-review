import * as vscode from "vscode"
import { Effect, Layer } from "effect"
import { NoWorkspaceFolder } from "../../services/errors.ts"
import type { FileStore, Settings } from "../../services/ports.ts"
import { fileStoreLayer } from "./file-store.ts"
import { settingsLayer } from "./settings.ts"

export interface FolderRef {
  readonly key: string
  readonly name: string
}

export const workspaceFolders = (): ReadonlyArray<vscode.WorkspaceFolder> => vscode.workspace.workspaceFolders ?? []

export const folderRef = (folder: vscode.WorkspaceFolder): FolderRef => ({ key: folder.uri.toString(), name: folder.name })

export const folderLayer = (folder: vscode.WorkspaceFolder): Layer.Layer<FileStore | Settings> =>
  Layer.mergeAll(fileStoreLayer(folder.uri), settingsLayer(folder))

export const findFolder = (key: string): Effect.Effect<vscode.WorkspaceFolder, NoWorkspaceFolder> =>
  Effect.suspend(() => {
    const folder = workspaceFolders().find((candidate) => candidate.uri.toString() === key)

    return folder === undefined ? Effect.fail(new NoWorkspaceFolder()) : Effect.succeed(folder)
  })

export const inFolder =
  (key: string) =>
  <A, E>(effect: Effect.Effect<A, E, FileStore | Settings>): Effect.Effect<A, E | NoWorkspaceFolder> =>
    findFolder(key).pipe(Effect.flatMap((folder) => Effect.provide(effect, folderLayer(folder))))
