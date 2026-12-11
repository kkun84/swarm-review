import * as vscode from "vscode"
import { Effect, Layer } from "effect"
import type { FileAccessFailed } from "../../services/errors.ts"
import { accessFile, moveFile } from "../../services/file-access.ts"
import { FileStore, type EntryType } from "../../services/ports.ts"

export const resolveIn = (root: vscode.Uri, path: string): vscode.Uri =>
  path === "" ? root : vscode.Uri.joinPath(root, ...path.split("/"))

const isNotFound = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "FileNotFound"

const has = (type: vscode.FileType, flag: vscode.FileType): boolean => (type & flag) !== 0

const typeOf = (type: vscode.FileType): EntryType => {
  if (has(type, vscode.FileType.SymbolicLink)) {
    return "other"
  }
  if (has(type, vscode.FileType.Directory)) {
    return "directory"
  }
  return has(type, vscode.FileType.File) ? "file" : "other"
}

export const fileStoreLayer = (root: vscode.Uri): Layer.Layer<FileStore> => {
  const attempt = <A>(path: string, run: (uri: vscode.Uri) => Thenable<A>): Effect.Effect<A, FileAccessFailed> =>
    accessFile(path, () => run(resolveIn(root, path)))
  const exists = (path: string): Effect.Effect<boolean, FileAccessFailed> =>
    attempt(path, (uri) =>
      Promise.resolve(vscode.workspace.fs.stat(uri)).then(
        () => true,
        (error: unknown) => {
          if (isNotFound(error)) {
            return false
          }
          throw error
        }
      )
    )
  const remove = (path: string, useTrash: boolean): Effect.Effect<void, FileAccessFailed> =>
    exists(path).pipe(
      Effect.flatMap((present) =>
        present ? attempt(path, (uri) => vscode.workspace.fs.delete(uri, { recursive: true, useTrash })) : Effect.void
      )
    )
  return Layer.succeed(FileStore, {
    read: (path) => attempt(path, (uri) => vscode.workspace.fs.readFile(uri)),
    write: (path, data) => attempt(path, (uri) => vscode.workspace.fs.writeFile(uri, data)),
    list: (path) =>
      exists(path).pipe(
        Effect.flatMap((present) =>
          present
            ? attempt(path, (uri) => vscode.workspace.fs.readDirectory(uri)).pipe(
                Effect.map((entries) => entries.map(([name, type]) => ({ name, type: typeOf(type) })))
              )
            : Effect.succeed([])
        )
      ),
    exists,
    makeDirectory: (path) => attempt(path, (uri) => vscode.workspace.fs.createDirectory(uri)),
    rename: (from, to) =>
      moveFile(from, to, () => vscode.workspace.fs.rename(resolveIn(root, from), resolveIn(root, to), { overwrite: true })),
    remove: (path) => remove(path, false),
    trash: (path) => remove(path, true)
  })
}
