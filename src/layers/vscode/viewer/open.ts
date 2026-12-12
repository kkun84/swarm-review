import * as vscode from "vscode"
import { snapshotPath, type Artifact, type Finding, type ReviewRun } from "../../../core/review-run.ts"
import { localTimeLabel } from "../../../core/run-view.ts"
import { findingRange } from "./snapshot-documents.ts"
import { snapshotUri } from "./snapshot-uri.ts"

export interface OpenTarget {
  readonly folder: string
  readonly directory: string
  readonly artifact?: number | undefined
  readonly pair?: number | undefined
  readonly finding?: string | undefined
}

const uriOf = (target: OpenTarget, artifact: Artifact | undefined, displayPath: string): vscode.Uri =>
  snapshotUri(
    artifact === undefined
      ? { folder: target.folder, directory: target.directory, uri: "", encoding: "utf-8" }
      : { folder: target.folder, directory: target.directory, uri: artifact.uri, encoding: artifact.encoding },
    displayPath
  )

const select = (editor: vscode.TextEditor, finding: Finding): void => {
  const { range } = findingRange(editor.document, finding)
  editor.selection = new vscode.Selection(range.start, range.end)
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport)
}

const findingOf = (run: ReviewRun, guid: string | undefined): Finding | undefined =>
  guid === undefined ? undefined : run.findings.find((candidate) => candidate.guid === guid)

const openArtifact = async (run: ReviewRun, target: OpenTarget, at: number): Promise<boolean> => {
  const artifact = run.artifacts[at]

  if (artifact === undefined) {
    return false
  }

  const editor = await vscode.window.showTextDocument(uriOf(target, artifact, artifact.uri), { preview: true })
  const finding = findingOf(run, target.finding)

  if (finding !== undefined) {
    select(editor, finding)
  }

  return true
}

const artifactAt = (run: ReviewRun, index: number | null): Artifact | undefined => (index === null ? undefined : run.artifacts[index])

const pairUris = (target: OpenTarget, before: Artifact | undefined, after: Artifact | undefined) => {
  const path = after?.originalPath ?? before?.originalPath ?? ""

  return {
    path,
    beforeUri: uriOf(target, before, before?.uri ?? snapshotPath("before", path)),
    afterUri: uriOf(target, after, after?.uri ?? snapshotPath("after", path))
  }
}

const openPair = async (run: ReviewRun, target: OpenTarget, at: number): Promise<boolean> => {
  const pair = run.kind === "diff" ? run.diff.pairs[at] : undefined

  if (pair === undefined) {
    return false
  }

  const { path, beforeUri, afterUri } = pairUris(target, artifactAt(run, pair.before), artifactAt(run, pair.after))
  await vscode.commands.executeCommand(
    "vscode.diff",
    beforeUri,
    afterUri,
    vscode.l10n.t("{0} (review {1})", path, localTimeLabel(new Date(run.startTime))),
    { preview: true }
  )
  const finding = findingOf(run, target.finding)

  if (finding !== undefined) {
    const side = finding.artifactIndex === pair.before ? beforeUri : afterUri
    const editor = vscode.window.visibleTextEditors.find((candidate) => candidate.document.uri.toString() === side.toString())

    if (editor !== undefined) {
      select(editor, finding)
    }
  }

  return true
}

export const openTarget = (run: ReviewRun, target: OpenTarget): Promise<boolean> => {
  if (target.pair === undefined) {
    return target.artifact === undefined ? Promise.resolve(false) : openArtifact(run, target, target.artifact)
  }

  return openPair(run, target, target.pair)
}
