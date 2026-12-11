import * as vscode from "vscode"
import { Effect, Layer } from "effect"
import { FileAccessFailed, NoWorkspaceFolder } from "../../services/errors.ts"
import { Entropy, FileStore } from "../../services/ports.ts"

// ファイル操作はvscode.workspace.fsで行う。Node.jsのfsと違い、web版とリモート接続でも動く。

/** ワークスペースの最初のフォルダ。 */
const workspaceRoot = Effect.suspend(() => {
  const folder = vscode.workspace.workspaceFolders?.[0]
  return folder === undefined ? Effect.fail(new NoWorkspaceFolder()) : Effect.succeed(folder.uri)
})

export const uriOf = (path: string): Effect.Effect<vscode.Uri, NoWorkspaceFolder> =>
  workspaceRoot.pipe(Effect.map((root) => (path === "" ? root : vscode.Uri.joinPath(root, ...path.split("/")))))

const attempt = <A>(path: string, run: (uri: vscode.Uri) => Thenable<A>): Effect.Effect<A, FileAccessFailed | NoWorkspaceFolder> =>
  uriOf(path).pipe(
    Effect.flatMap((uri) =>
      Effect.tryPromise({ try: () => Promise.resolve(run(uri)), catch: (error) => new FileAccessFailed({ path, detail: String(error) }) })
    )
  )

const exists = (path: string): Effect.Effect<boolean, NoWorkspaceFolder> =>
  uriOf(path).pipe(
    Effect.flatMap((uri) =>
      Effect.promise(() =>
        Promise.resolve(vscode.workspace.fs.stat(uri)).then(
          () => true,
          () => false
        )
      )
    )
  )

/** パスがあれば`found`、無ければ`missing`を実行する。 */
const whenExists = <A, E>(path: string, found: Effect.Effect<A, E>, missing: Effect.Effect<A>): Effect.Effect<A, E | NoWorkspaceFolder> =>
  exists(path).pipe(Effect.flatMap((present) => (present ? found : missing)))

export const FileStoreLive = Layer.succeed(FileStore, {
  read: (path) => attempt(path, (uri) => vscode.workspace.fs.readFile(uri)),
  // writeFileは親フォルダが無ければ作る。
  write: (path, data) => attempt(path, (uri) => vscode.workspace.fs.writeFile(uri, data)),
  list: (path) =>
    whenExists(
      path,
      attempt(path, (uri) => vscode.workspace.fs.readDirectory(uri)).pipe(
        Effect.map((entries) => entries.map(([name, type]) => ({ name, directory: (type & vscode.FileType.Directory) !== 0 })))
      ),
      Effect.succeed([])
    ),
  exists,
  rename: (from, to) =>
    uriOf(to).pipe(Effect.flatMap((target) => attempt(from, (uri) => vscode.workspace.fs.rename(uri, target, { overwrite: true })))),
  remove: (path) =>
    whenExists(
      path,
      attempt(path, (uri) => vscode.workspace.fs.delete(uri, { recursive: true, useTrash: true })),
      Effect.void
    )
})

// crypto.getRandomValuesは、desktop版の拡張ホストにもweb版の拡張ホストにもある。
export const EntropyLive = Layer.succeed(Entropy, {
  bytes: (count) => Effect.sync(() => [...globalThis.crypto.getRandomValues(new Uint8Array(count))])
})
