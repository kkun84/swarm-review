import { randomBytes } from "node:crypto"
import * as vscode from "vscode"
import { Effect, Schema } from "effect"
import { filesWithFindings } from "../../../core/run-view.ts"
import type { RunEntry } from "../../../services/history.ts"
import { openCriterion, openTarget, OVERVIEW_VIEW_TYPE } from "./open.ts"
import { loadResultUri } from "./result-uri.ts"
import type { RunCache } from "./run-cache.ts"
import { firstLine, overviewHtml } from "./run-overview.ts"
import { watchResultFile } from "./watch.ts"

const isOverviewMessage = Schema.is(Schema.Union([Schema.Struct({ file: Schema.Finite }), Schema.Struct({ criterion: Schema.Finite })]))

export const overviewEditor = (cache: RunCache): vscode.Disposable => {
  const load = async (uri: vscode.Uri): Promise<void> => {
    await Effect.runPromise(loadResultUri(uri, cache, true))
  }

  const provider: vscode.CustomReadonlyEditorProvider = {
    openCustomDocument: async (uri) => {
      await load(uri)

      const watcher = watchResultFile(uri, () => {
        cache.invalidate(uri.toString())
        void load(uri)
      })

      return {
        uri,
        dispose: () => {
          watcher.dispose()
        }
      }
    },
    resolveCustomEditor: async (document, webviewPanel) => {
      const source = document.uri.toString()
      const nonce = randomBytes(16).toString("hex")
      let rendered = ""
      let lastEntry: RunEntry | undefined
      webviewPanel.webview.options = { enableScripts: true, localResourceRoots: [] }

      const render = async (): Promise<void> => {
        const entry = cache.entry(source) ?? (await Effect.runPromise(loadResultUri(document.uri, cache)))

        if (entry === lastEntry) return

        lastEntry = entry
        const html = overviewHtml(entry, nonce)

        if (html !== rendered) {
          rendered = html
          webviewPanel.webview.html = html
        }
      }

      await render()

      const subscription = cache.onDidChange(() => {
        void render()
      })

      const messages = webviewPanel.webview.onDidReceiveMessage((raw) => {
        const received: unknown = raw

        const run = cache.run(source)

        if (run === undefined || !isOverviewMessage(received)) return

        if ("criterion" in received) {
          const rule = run.rules[received.criterion]

          if (rule !== undefined) void openCriterion(source, run, rule.id)

          return
        }

        const file = filesWithFindings(run)[received.file]

        if (file !== undefined) {
          void openTarget(run, { source, artifact: file.artifact, pair: file.pair, line: firstLine(file) })
        }
      })

      webviewPanel.onDidDispose(() => {
        subscription.dispose()
        messages.dispose()
      })
    }
  }

  return vscode.window.registerCustomEditorProvider(OVERVIEW_VIEW_TYPE, provider, {
    webviewOptions: { enableFindWidget: true },
    supportsMultipleEditorsPerDocument: true
  })
}
