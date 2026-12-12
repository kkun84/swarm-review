import * as vscode from "vscode"
import { affectsRunList } from "../../../core/run-view.ts"
import { historyFolderOf } from "../settings.ts"
import { workspaceFolders } from "../workspace.ts"

const RELOAD_DELAY_MS = 300

const pathInHistory = (root: vscode.Uri, uri: vscode.Uri): string | undefined => {
  if (uri.path === root.path) {
    return ""
  }

  return uri.path.startsWith(`${root.path}/`) ? uri.path.slice(root.path.length + 1) : undefined
}

export const watchHistory = (reload: () => void): vscode.Disposable => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let watchers: ReadonlyArray<vscode.Disposable> = []

  const schedule = (): void => {
    clearTimeout(timer)
    timer = setTimeout(reload, RELOAD_DELAY_MS)
  }

  const unwatch = (): void => {
    for (const watcher of watchers) watcher.dispose()
    watchers = []
  }

  const watch = (): void => {
    unwatch()
    watchers = workspaceFolders().map((folder) => {
      const history = historyFolderOf(folder)
      const root = vscode.Uri.joinPath(folder.uri, ...history.split("/"))
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, `${history}/**`))

      const onChange = (uri: vscode.Uri): void => {
        const path = pathInHistory(root, uri)

        if (path !== undefined && affectsRunList(path)) {
          schedule()
        }
      }

      return vscode.Disposable.from(watcher, watcher.onDidCreate(onChange), watcher.onDidChange(onChange), watcher.onDidDelete(onChange))
    })
    schedule()
  }

  watch()

  const subscriptions = [
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("swarmReview.historyFolder")) {
        watch()
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(watch)
  ]

  return {
    dispose: () => {
      clearTimeout(timer)
      unwatch()

      for (const subscription of subscriptions) subscription.dispose()
    }
  }
}
