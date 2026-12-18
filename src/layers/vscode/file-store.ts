import * as vscode from "vscode"
import { Effect, Layer, Schema } from "effect"
import type { FileAccessFailed } from "../../services/errors.ts"
import { accessFile } from "../../services/file-access.ts"
import { Entropy, FileStore, type EntryType } from "../../services/ports.ts"

export const resolveIn = (root: vscode.Uri, path: string): vscode.Uri =>
  path === "" ? root : vscode.Uri.joinPath(root, ...path.split("/"))

const isNotFound = Schema.is(Schema.Struct({ code: Schema.Literal("FileNotFound") }))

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

export const fileStoreLayer = (root: vscode.Uri): Layer.Layer<FileStore | Entropy> => {
  const attempt = <A>(path: string, run: (uri: vscode.Uri) => Thenable<A>): Effect.Effect<A, FileAccessFailed> =>
    accessFile(path, () => run(resolveIn(root, path)))

  const exists = (path: string): Effect.Effect<boolean, FileAccessFailed> =>
    attempt(path, (uri) =>
      Promise.resolve(vscode.workspace.fs.stat(uri)).then(
        () => true,
        (cause: unknown) => {
          if (isNotFound(cause)) {
            return false
          }

          throw cause
        }
      )
    )

  const remove = (path: string, useTrash: boolean): Effect.Effect<void, FileAccessFailed> =>
    exists(path).pipe(
      Effect.flatMap((present) =>
        present ? attempt(path, (uri) => vscode.workspace.fs.delete(uri, { recursive: true, useTrash })) : Effect.void
      )
    )

  const store = Layer.succeed(FileStore, {
    locate: (path) => resolveIn(root, path).toString(),
    read: (path) => attempt(path, (uri) => vscode.workspace.fs.readFile(uri)),
    write: (path, data) => attempt(path, (uri) => vscode.workspace.fs.writeFile(uri, data)),
    list: (path) =>
      attempt(path, (uri) =>
        Promise.resolve(vscode.workspace.fs.readDirectory(uri)).then(
          (entries) => entries.map(([name, type]) => ({ name, type: typeOf(type) })),
          (cause: unknown) => {
            if (isNotFound(cause)) {
              return []
            }

            throw cause
          }
        )
      ),
    exists,
    makeDirectory: (path) => attempt(path, (uri) => vscode.workspace.fs.createDirectory(uri)),
    replace: (path, data) => attempt(path, (uri) => vscode.workspace.fs.writeFile(uri, data)),
    remove: (path) => remove(path, false),
    trash: (path) => remove(path, true)
  })

  return Layer.merge(
    store,
    Layer.succeed(Entropy, { bytes: (count) => Effect.sync(() => [...crypto.getRandomValues(new Uint8Array(count))]) })
  )
}
