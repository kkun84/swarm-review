import * as vscode from "vscode"
import { ManagedRuntime } from "effect"
import { vscodeLayer } from "../../layers/vscode/index.ts"
import { historyTreeProvider } from "../../layers/vscode/viewer/history-tree.ts"
import { RunCache } from "../../layers/vscode/viewer/run-cache.ts"
import { SCHEME, findingComments, artifactContentProvider } from "../../layers/vscode/viewer/artifact-documents.ts"
import { watchHistory } from "../../layers/vscode/viewer/watch.ts"
import { commands, refresh, reportFailures, type AppRuntime } from "./commands.ts"

let current: AppRuntime | undefined

export const activate = (context: vscode.ExtensionContext): void => {
  const runtime: AppRuntime = ManagedRuntime.make(vscodeLayer)
  current = runtime
  const cache = new RunCache()
  const treeProvider = historyTreeProvider(cache)
  const contentProvider = artifactContentProvider(cache)
  context.subscriptions.push(
    contentProvider,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, contentProvider),
    treeProvider,
    vscode.window.createTreeView("swarmReview.history", { treeDataProvider: treeProvider, showCollapseAll: true }),
    findingComments(cache),
    watchHistory(() => void runtime.runPromise(refresh(cache).pipe(reportFailures("swarmReview.refresh")))),
    ...commands(cache, context.extension.id).map((command) => command.register(runtime))
  )
}

export const deactivate = (): Promise<void> | undefined => {
  const runtime = current
  current = undefined

  return runtime?.dispose()
}
