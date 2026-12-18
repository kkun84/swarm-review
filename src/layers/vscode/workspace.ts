import * as vscode from "vscode"
import { Effect, Layer } from "effect"
import { baseName } from "../../core/paths.ts"
import { NoWorkspaceFolder } from "../../services/errors.ts"
import type { Entropy, FileStore, Settings } from "../../services/ports.ts"
import { fileStoreLayer, resolveIn } from "./file-store.ts"
import { settingsLayer } from "./settings.ts"

export interface FolderRef {
  readonly key: string
  readonly name: string
}

export const workspaceFolders = (): ReadonlyArray<vscode.WorkspaceFolder> => vscode.workspace.workspaceFolders ?? []

export const folderRef = (folder: vscode.WorkspaceFolder): FolderRef => ({ key: folder.uri.toString(), name: folder.name })

export const folderLayer = (folder: vscode.WorkspaceFolder): Layer.Layer<FileStore | Entropy | Settings> =>
  Layer.mergeAll(fileStoreLayer(folder.uri), settingsLayer(folder))

export const findFolder = (key: string | undefined): Effect.Effect<vscode.WorkspaceFolder, NoWorkspaceFolder> =>
  Effect.suspend(() => {
    const folder = key === undefined ? undefined : workspaceFolders().find((candidate) => candidate.uri.toString() === key)

    return folder === undefined ? Effect.fail(new NoWorkspaceFolder()) : Effect.succeed(folder)
  })

export const inFolder =
  (key: string | undefined) =>
  <A, E>(effect: Effect.Effect<A, E, FileStore | Entropy | Settings>): Effect.Effect<A, E | NoWorkspaceFolder> =>
    findFolder(key).pipe(Effect.flatMap((folder) => Effect.provide(effect, folderLayer(folder))))

export const sourceOf = (folderKey: string, file: string): string => resolveIn(vscode.Uri.parse(folderKey), file).toString()

export const folderKeyOf = (source: string): string | undefined =>
  vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(source))?.uri.toString()

export const atUri = (uri: vscode.Uri) => ({
  file: baseName(uri.path),
  provide: <A, E>(effect: Effect.Effect<A, E, FileStore | Entropy>): Effect.Effect<A, E> =>
    Effect.provide(effect, fileStoreLayer(vscode.Uri.joinPath(uri, "..")))
})
