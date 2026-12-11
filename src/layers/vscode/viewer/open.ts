import * as vscode from "vscode"
import type { Artifact, ReviewRun } from "../../../core/review-run.ts"
import type { RunCache } from "./run-cache.ts"
import { findingRange } from "./snapshot-documents.ts"
import { snapshotUri } from "./snapshot-uri.ts"

export interface OpenTarget {
  readonly directory: string
  readonly artifact?: number | undefined
  readonly pair?: number | undefined
  /** 移動先の指摘の`guid`。 */
  readonly finding?: string | undefined
}

const uriOf = (directory: string, artifact: Artifact | undefined, displayPath: string): vscode.Uri =>
  snapshotUri(
    artifact?.snapshotStored === true
      ? { directory, uri: artifact.uri, encoding: artifact.encoding }
      : { directory, uri: "", encoding: "utf-8" },
    displayPath
  )

const reveal = async (run: ReviewRun, directory: string, guid: string | undefined): Promise<void> => {
  const finding = run.findings.find((candidate) => candidate.guid === guid)
  const artifact = finding === undefined ? undefined : run.artifacts[finding.artifactIndex]
  if (finding === undefined || artifact === undefined) {
    return
  }
  const target = uriOf(directory, artifact, artifact.uri).query
  const editor = vscode.window.visibleTextEditors.find((candidate) => candidate.document.uri.query === target)
  if (editor === undefined) {
    return
  }
  const { range } = findingRange(editor.document, finding)
  editor.selection = new vscode.Selection(range.start, range.end)
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport)
  await vscode.window.showTextDocument(editor.document, editor.viewColumn)
}

/** スナップショットを読み取り専用で開く。差分レビューのファイルは差分ビューで開く。 */
export const openTarget = async (cache: RunCache, target: OpenTarget): Promise<void> => {
  const run = cache.run(target.directory)
  if (run === undefined) {
    return
  }
  const pair = target.pair === undefined ? undefined : run.diff?.pairs[target.pair]
  if (pair === undefined) {
    const artifact = target.artifact === undefined ? undefined : run.artifacts[target.artifact]
    if (artifact === undefined) {
      return
    }
    await vscode.window.showTextDocument(uriOf(target.directory, artifact, artifact.uri), { preview: true })
  } else {
    const before = pair.before === null ? undefined : run.artifacts[pair.before]
    const after = pair.after === null ? undefined : run.artifacts[pair.after]
    await vscode.commands.executeCommand(
      "vscode.diff",
      uriOf(target.directory, before, before?.uri ?? `snapshot/before/${pair.path}`),
      uriOf(target.directory, after, after?.uri ?? `snapshot/after/${pair.path}`),
      vscode.l10n.t("{0} (review {1})", pair.path, run.startTime.slice(0, 16).replace("T", " ")),
      { preview: true }
    )
  }
  await reveal(run, target.directory, target.finding)
}
