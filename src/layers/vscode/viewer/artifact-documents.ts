import * as vscode from "vscode"
import { fitRange, regionToRange } from "../../../core/position.ts"
import type { Finding, ReviewRun } from "../../../core/review-run.ts"
import type { RunCache } from "./run-cache.ts"
import { parseArtifactUri, SCHEME, type ArtifactRef } from "./artifact-uri.ts"

const contentsOf = (cache: RunCache, ref: ArtifactRef): string =>
  ref.artifact === null ? "" : (cache.run(ref.folder, ref.file)?.artifacts[ref.artifact]?.contents ?? "")

export const artifactContentProvider = (cache: RunCache): vscode.TextDocumentContentProvider & vscode.Disposable => {
  const changed = new vscode.EventEmitter<vscode.Uri>()

  const subscription = cache.onDidChange(() => {
    for (const document of vscode.workspace.textDocuments) {
      if (document.uri.scheme === SCHEME) changed.fire(document.uri)
    }
  })

  return {
    onDidChange: changed.event,
    provideTextDocumentContent: (uri) => {
      const ref = parseArtifactUri(uri)

      if (ref === undefined) {
        throw new Error(`Not a swarm-review URI: ${uri.toString()}`)
      }

      return contentsOf(cache, ref)
    },
    dispose: () => {
      subscription.dispose()
      changed.dispose()
    }
  }
}

const findingsOf = (run: ReviewRun, ref: ArtifactRef): ReadonlyArray<Finding> =>
  run.findings.filter((finding) => finding.artifactIndex === ref.artifact)

const lineLengthsOf = (document: vscode.TextDocument): ReadonlyArray<number> =>
  Array.from({ length: document.lineCount }, (_, line) => document.lineAt(line).text.length)

export interface FindingRange {
  readonly range: vscode.Range
  readonly outOfRange: boolean
}

export const findingRange = (
  document: vscode.TextDocument,
  finding: Finding,
  lineLengths: ReadonlyArray<number> = lineLengthsOf(document)
): FindingRange => {
  const fitted = fitRange(regionToRange(finding.region), lineLengths)
  const end = fitted.range.endCharacter ?? lineLengths[fitted.range.endLine] ?? 0

  return {
    range: new vscode.Range(fitted.range.startLine, fitted.range.startCharacter, fitted.range.endLine, end),
    outOfRange: fitted.outOfRange
  }
}

const levelLabel = (finding: Finding): string =>
  ({ error: vscode.l10n.t("Error"), warning: vscode.l10n.t("Warning"), note: vscode.l10n.t("Note") })[finding.level]

const createThread = (
  controller: vscode.CommentController,
  document: vscode.TextDocument,
  run: ReviewRun,
  finding: Finding,
  lineLengths: ReadonlyArray<number>
): vscode.CommentThread => {
  const { range, outOfRange } = findingRange(document, finding, lineLengths)
  const criterion = run.criteria.find((candidate) => candidate.id === finding.criterionId)

  const body = new vscode.MarkdownString().appendText(
    outOfRange
      ? `${vscode.l10n.t("(The recorded position is outside this file: line {0})", finding.region.startLine)}\n\n${finding.message}`
      : finding.message
  )

  const comment: vscode.Comment = {
    author: { name: criterion?.name ?? finding.criterionId },
    body,
    mode: vscode.CommentMode.Preview,
    label: levelLabel(finding)
  }

  const thread = controller.createCommentThread(document.uri, range, [comment])
  thread.canReply = false
  thread.label = criterion?.name ?? finding.criterionId
  thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded

  return thread
}

const runKey = (run: ReviewRun): string => `${run.endTime}|${run.findings.map((finding) => finding.guid).join(",")}`

export const findingComments = (cache: RunCache): vscode.Disposable => {
  const controller = vscode.comments.createCommentController("swarmReview", vscode.l10n.t("Swarm Review"))
  const threads = new Map<string, { readonly key: string; readonly threads: ReadonlyArray<vscode.CommentThread> }>()

  const decoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground"),
    borderColor: new vscode.ThemeColor("editorWarning.foreground"),
    borderStyle: "none none dotted none",
    borderWidth: "1px"
  })

  const located = (document: vscode.TextDocument): { readonly ref: ArtifactRef; readonly run: ReviewRun } | undefined => {
    const ref = parseArtifactUri(document.uri)
    const run = ref === undefined ? undefined : cache.run(ref.folder, ref.file)

    return ref === undefined || run === undefined ? undefined : { ref, run }
  }

  const hide = (document: vscode.TextDocument): void => {
    for (const thread of threads.get(document.uri.toString())?.threads ?? []) {
      thread.dispose()
    }

    threads.delete(document.uri.toString())
  }

  const show = (document: vscode.TextDocument): void => {
    const found = located(document)
    const shown = threads.get(document.uri.toString())

    if (found !== undefined && shown?.key === runKey(found.run)) {
      return
    }

    hide(document)

    if (found === undefined) {
      return
    }

    const lineLengths = lineLengthsOf(document)
    threads.set(document.uri.toString(), {
      key: runKey(found.run),
      threads: findingsOf(found.run, found.ref).map((finding) => createThread(controller, document, found.run, finding, lineLengths))
    })
  }

  const decorate = (): void => {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme !== SCHEME) {
        continue
      }

      const found = located(editor.document)
      const lineLengths = lineLengthsOf(editor.document)
      editor.setDecorations(
        decoration,
        found === undefined
          ? []
          : findingsOf(found.run, found.ref).map((finding) => findingRange(editor.document, finding, lineLengths).range)
      )
    }
  }

  const refresh = (): void => {
    for (const document of vscode.workspace.textDocuments) {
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
