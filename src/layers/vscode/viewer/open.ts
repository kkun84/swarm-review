import * as vscode from "vscode"
import { anchorIn } from "../../../core/anchor.ts"
import { criterionFileOf, criterionFileText } from "../../../core/front-matter.ts"
import { localTimeLabel } from "../../../core/local-time.ts"
import { baseName } from "../../../core/paths.ts"
import { criterionOf, type ReviewRun } from "../../../core/review-run.ts"
import { artifactContents } from "../../../core/run-view.ts"
import { resolveIn } from "../file-store.ts"
import { folderKeyOf } from "../workspace.ts"
import {
  artifactLocation,
  criterionLocation,
  fileUri,
  pairLocations,
  parseDocumentUri,
  resolveCriterion,
  resolveLocation,
  workspacePathOf
} from "./document-uri.ts"

export const OVERVIEW_VIEW_TYPE = "reviewdesk.overview"

interface OpenTarget {
  readonly source: string
  readonly artifact?: number | undefined
  readonly pair?: number | undefined
  readonly line?: number | undefined
}

const showOptions = (line: number | undefined): vscode.TextDocumentShowOptions => {
  if (line === undefined) return { preview: true }

  const at = Math.max(0, line - 1)

  return { preview: true, selection: new vscode.Range(at, 0, at, 0) }
}

const reviewLabel = (run: ReviewRun, path: string): string =>
  vscode.l10n.t("{0} (review {1})", baseName(path), localTimeLabel(new Date(run.startTime)))

const openArtifact = async (run: ReviewRun, target: OpenTarget, at: number): Promise<boolean> => {
  const location = artifactLocation(run, at)

  if (location === undefined) {
    return false
  }

  await vscode.commands.executeCommand(
    "vscode.open",
    fileUri(target.source, location),
    showOptions(target.line),
    reviewLabel(run, location.path)
  )

  return true
}

const openPair = async (run: ReviewRun, target: OpenTarget, at: number): Promise<boolean> => {
  const pair = run.kind === "diff" ? run.diff.pairs[at] : undefined

  if (pair === undefined) {
    return false
  }

  const { before, after } = pairLocations(run, pair)
  await vscode.commands.executeCommand(
    "vscode.diff",
    fileUri(target.source, before),
    fileUri(target.source, after),
    reviewLabel(run, after.path),
    showOptions(target.line)
  )

  return true
}

export const openTarget = (run: ReviewRun, target: OpenTarget): Promise<boolean> => {
  if (target.pair === undefined) {
    return target.artifact === undefined ? Promise.resolve(false) : openArtifact(run, target, target.artifact)
  }

  return openPair(run, target, target.pair)
}

export const openCriterion = async (
  source: string,
  run: ReviewRun,
  ruleId: string,
  viewColumn: vscode.ViewColumn = vscode.ViewColumn.Active
): Promise<boolean> => {
  if (criterionOf(run, ruleId) === undefined) return false

  await vscode.window.showTextDocument(fileUri(source, criterionLocation(ruleId)), { preview: true, viewColumn })

  return true
}

export const openOverview = async (uri: vscode.Uri): Promise<void> => {
  await vscode.commands.executeCommand("vscode.openWith", uri, OVERVIEW_VIEW_TYPE, { preview: true })
}

export const runSourceOf = (uri: vscode.Uri): string | undefined => parseDocumentUri(uri)?.source

export const overviewOf = (uri: vscode.Uri): vscode.Uri | undefined => {
  const source = runSourceOf(uri)

  return source === undefined ? undefined : vscode.Uri.parse(source)
}

interface WorkspaceFile {
  readonly uri: vscode.Uri
  readonly snapshot: string
}

export const workspaceFileOf = (run: ReviewRun, uri: vscode.Uri): WorkspaceFile | undefined => {
  const ref = parseDocumentUri(uri)

  if (ref?.kind !== "file") return undefined

  const folder = folderKeyOf(ref.source)
  const path = workspacePathOf(run, ref)
  const criterion = resolveCriterion(run, ref)

  if (folder === undefined || path === undefined) return undefined

  return {
    uri: resolveIn(vscode.Uri.parse(folder), path),
    snapshot:
      criterion === undefined ? artifactContents(run, resolveLocation(run, ref) ?? null) : criterionFileText(criterionFileOf(criterion))
  }
}

export const openWorkspaceFile = async (file: WorkspaceFile, line: number | undefined): Promise<void> => {
  const document = await vscode.workspace.openTextDocument(file.uri)
  const anchor = line === undefined ? undefined : anchorIn(file.snapshot, document.getText(), line + 1, line + 1)
  const at = anchor?.kind === "current" ? anchor.startLine - 1 : undefined

  await vscode.window.showTextDocument(document, at === undefined ? {} : { selection: new vscode.Range(at, 0, at, 0) })
}
