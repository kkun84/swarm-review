import * as vscode from "vscode"
import { Effect, ManagedRuntime } from "effect"
import { vscodeLayer } from "../../layers/vscode/index.ts"
import { historyTreeProvider } from "../../layers/vscode/viewer/history-tree.ts"
import { RunCache } from "../../layers/vscode/viewer/run-cache.ts"
import { SCHEME, snapshotComments, snapshotContentProvider } from "../../layers/vscode/viewer/snapshot-documents.ts"
import { readSnapshot } from "../../services/history.ts"
import { Settings } from "../../services/ports.ts"
import { commands, refresh, reportFailures, type AppRuntime } from "./commands.ts"

const watchHistory = (runtime: AppRuntime, cache: RunCache): vscode.Disposable => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let watcher: vscode.FileSystemWatcher | undefined
  const reload = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => void runtime.runPromise(refresh(cache).pipe(reportFailures("swarmReview.refresh"))), 300)
  }
  const watch = async (): Promise<void> => {
    watcher?.dispose()
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (folder === undefined) {
      return
    }
    const { historyFolder } = await runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* Settings).read
      })
    )
    watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, `${historyFolder}/**`))
    watcher.onDidCreate(reload)
    watcher.onDidChange(reload)
    watcher.onDidDelete(reload)
    reload()
  }
  void watch()
  const configuration = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("swarmReview.historyFolder")) {
      void watch()
    }
  })
  return {
    dispose: () => {
      clearTimeout(timer)
      watcher?.dispose()
      configuration.dispose()
    }
  }
}

export const activate = (context: vscode.ExtensionContext): void => {
  const runtime: AppRuntime = ManagedRuntime.make(vscodeLayer)
  const cache = new RunCache()
  const treeProvider = historyTreeProvider(cache)
  const read = (ref: { readonly directory: string; readonly uri: string; readonly encoding: string }): Promise<string> =>
    runtime.runPromise(readSnapshot(ref.directory, ref.uri, ref.encoding))
  context.subscriptions.push(
    { dispose: () => void runtime.dispose() },
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, snapshotContentProvider(read)),
    treeProvider,
    vscode.window.createTreeView("swarmReview.history", { treeDataProvider: treeProvider, showCollapseAll: true }),
    snapshotComments(cache),
    watchHistory(runtime, cache),
    ...commands(cache).map((command) => command.register(runtime))
  )
}
