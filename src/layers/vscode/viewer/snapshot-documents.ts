import * as vscode from "vscode"
import { fitRange, regionToRange } from "../../../core/position.ts"
import type { Finding, ReviewRun } from "../../../core/review-run.ts"
import type { RunCache } from "./run-cache.ts"
import { parseSnapshotUri, SCHEME, type SnapshotRef } from "./snapshot-uri.ts"

/** スナップショットの本文を読む。失敗したら例外を投げ、VS Codeが文書を開けなかったと表示する。 */
export type ReadSnapshot = (ref: SnapshotRef) => Promise<string>

export const snapshotContentProvider = (read: ReadSnapshot): vscode.TextDocumentContentProvider => ({
  provideTextDocumentContent: (uri) => {
    const ref = parseSnapshotUri(uri)
    if (ref === undefined) {
      throw new Error(`Not a snapshot URI: ${uri.toString()}`)
    }
    return ref.uri === "" ? "" : read(ref)
  }
})

/** 文書の中の指摘。 */
const findingsOf = (run: ReviewRun, ref: SnapshotRef): ReadonlyArray<Finding> =>
  run.findings.filter((finding) => run.artifacts[finding.artifactIndex]?.uri === ref.uri)

/** 指摘の範囲を、文書の行に収めたエディタの範囲にする。 */
export const findingRange = (
  document: vscode.TextDocument,
  finding: Finding
): { readonly range: vscode.Range; readonly outOfRange: boolean } => {
  const lineLengths = Array.from({ length: document.lineCount }, (_, line) => document.lineAt(line).text.length)
  const fitted = fitRange(regionToRange(finding.region), lineLengths)
  const end = fitted.range.endCharacter ?? lineLengths[fitted.range.endLine] ?? 0
  return {
    range: new vscode.Range(fitted.range.startLine, fitted.range.startCharacter, fitted.range.endLine, end),
    outOfRange: fitted.outOfRange
  }
}

const levelLabel = (finding: Finding): string =>
  ({ error: vscode.l10n.t("Error"), warning: vscode.l10n.t("Warning"), note: vscode.l10n.t("Note") })[finding.level]

/** 1件の指摘のコメントスレッドを作る。返信はできない。 */
const createThread = (
  controller: vscode.CommentController,
  document: vscode.TextDocument,
  run: ReviewRun,
  finding: Finding
): vscode.CommentThread => {
  const { range, outOfRange } = findingRange(document, finding)
  const criterion = run.criteria.find((candidate) => candidate.id === finding.criterionId)
  const body = new vscode.MarkdownString(
    outOfRange
      ? `${vscode.l10n.t("(The recorded position is outside this file: line {0})", finding.region.startLine)}\n\n${finding.message}`
      : finding.message
  )
  const comment: vscode.Comment = {
    author: { name: criterion?.name ?? finding.criterionId },
    body,
    mode: vscode.CommentMode.Preview,
    label: levelLabel(finding),
    contextValue: finding.guid
  }
  const thread = controller.createCommentThread(document.uri, range, [comment])
  thread.canReply = false
  thread.label = criterion?.name ?? finding.criterionId
  thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded
  return thread
}

/**
 * スナップショットの文書に、指摘をコメントのスレッドと範囲の強調で表示する。
 *
 * スレッドは文書を開いた時に作り、閉じた時に消す。開いていない実行の指摘が
 * コメントパネルに並ばないようにする。
 */
export const snapshotComments = (cache: RunCache): vscode.Disposable => {
  const controller = vscode.comments.createCommentController("swarmReview", vscode.l10n.t("Swarm Review"))
  const threads = new Map<string, ReadonlyArray<vscode.CommentThread>>()
  const decoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground"),
    borderColor: new vscode.ThemeColor("editorWarning.foreground"),
    borderStyle: "none none dotted none",
    borderWidth: "1px"
  })
  const located = (document: vscode.TextDocument): { readonly ref: SnapshotRef; readonly run: ReviewRun } | undefined => {
    const ref = parseSnapshotUri(document.uri)
    const run = ref === undefined ? undefined : cache.run(ref.directory)
    return ref === undefined || run === undefined ? undefined : { ref, run }
  }
  const show = (document: vscode.TextDocument): void => {
    const found = located(document)
    if (found === undefined || threads.has(document.uri.toString())) {
      return
    }
    threads.set(
      document.uri.toString(),
      findingsOf(found.run, found.ref).map((finding) => createThread(controller, document, found.run, finding))
    )
  }
  const hide = (document: vscode.TextDocument): void => {
    for (const thread of threads.get(document.uri.toString()) ?? []) {
      thread.dispose()
    }
    threads.delete(document.uri.toString())
  }
  const decorate = (): void => {
    for (const editor of vscode.window.visibleTextEditors) {
      const found = located(editor.document)
      if (found !== undefined) {
        editor.setDecorations(
          decoration,
          findingsOf(found.run, found.ref).map((finding) => findingRange(editor.document, finding).range)
        )
      }
    }
  }
  const refresh = (): void => {
    for (const document of vscode.workspace.textDocuments) {
      hide(document)
      show(document)
    }
    decorate()
  }
  const disposables: ReadonlyArray<vscode.Disposable> = [
    vscode.workspace.onDidOpenTextDocument(show),
    vscode.workspace.onDidCloseTextDocument(hide),
    vscode.window.onDidChangeVisibleTextEditors(decorate),
    cache.onDidChange(refresh),
    controller,
    decoration
  ]
  refresh()
  return {
    dispose: () => {
      for (const disposable of disposables) disposable.dispose()
    }
  }
}

export { SCHEME }
