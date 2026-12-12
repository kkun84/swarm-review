import * as vscode from "vscode"
import { buildTree, type TreeNode } from "../../../core/file-tree.ts"
import type { DiffSide, DiffState, Finding, ReviewRun } from "../../../core/review-run.ts"
import { runIdTime } from "../../../core/run-id.ts"
import { filesWithFindings, localTimeLabel } from "../../../core/run-view.ts"
import type { RunEntry } from "../../../services/history.ts"
import type { FolderRef } from "../workspace.ts"
import type { FolderRuns, RunCache } from "./run-cache.ts"

export interface FileTarget {
  readonly folder: string
  readonly directory: string
  readonly artifact?: number
  readonly pair?: number
}

type CompleteEntry = Extract<RunEntry, { status: "complete" }>

export type HistoryNode =
  | { readonly kind: "workspace"; readonly group: FolderRuns }
  | { readonly kind: "run"; readonly folder: FolderRef; readonly entry: RunEntry }
  | {
      readonly kind: "folder"
      readonly entry: CompleteEntry
      readonly name: string
      readonly children: ReadonlyArray<TreeNode<FileValue>>
    }
  | { readonly kind: "file"; readonly entry: CompleteEntry; readonly name: string; readonly value: FileValue }
  | { readonly kind: "finding"; readonly entry: CompleteEntry; readonly finding: Finding; readonly target: FileTarget }

interface FileValue {
  readonly target: FileTarget
  readonly findings: ReadonlyArray<Finding>
  readonly from: string | undefined
  readonly side: DiffSide | undefined
}

const OPEN_COMMAND = "swarmReview.open"

const fileValues = (
  folder: FolderRef,
  directory: string,
  run: ReviewRun
): ReadonlyArray<{ readonly path: string; readonly value: FileValue }> =>
  filesWithFindings(run).map((file) => ({
    path: file.path,
    value: {
      target: {
        folder: folder.key,
        directory,
        ...(file.artifact === undefined ? {} : { artifact: file.artifact }),
        ...(file.pair === undefined ? {} : { pair: file.pair })
      },
      findings: file.findings,
      from: file.from,
      side: file.side
    }
  }))

const children = (entry: CompleteEntry, nodes: ReadonlyArray<TreeNode<FileValue>>): ReadonlyArray<HistoryNode> =>
  nodes.map((node) =>
    node.kind === "folder"
      ? { kind: "folder", entry, name: node.name, children: node.children }
      : { kind: "file", entry, name: node.name, value: node.value }
  )

const kindLabel = (run: ReviewRun): string => ({ paths: vscode.l10n.t("Files"), diff: vscode.l10n.t("Diff") })[run.kind]

const pathLabel = (path: string): string => (path === "" ? "." : path)

const stateLabel = (state: DiffState): string => state.label ?? pathLabel(state.path)

const subjectLabel = (run: ReviewRun): string =>
  run.kind === "diff" ? `${stateLabel(run.diff.before)} → ${stateLabel(run.diff.after)}` : run.targets.map(pathLabel).join(", ")

const sideLabel = (side: DiffSide): string => ({ before: vscode.l10n.t("Before"), after: vscode.l10n.t("After") })[side]

const fileDescription = (value: FileValue): string =>
  [
    String(value.findings.length),
    ...(value.from === undefined ? [] : [`← ${value.from}`]),
    ...(value.side === undefined ? [] : [sideLabel(value.side)])
  ].join(" · ")

const startLabel = (entry: RunEntry): string => {
  const time = entry.status === "complete" ? new Date(entry.run.startTime) : runIdTime(entry.id)

  return time === undefined || Number.isNaN(time.getTime()) ? entry.id : localTimeLabel(time)
}

const runTooltip = (run: ReviewRun): vscode.MarkdownString => {
  const tooltip = new vscode.MarkdownString()
  tooltip.appendMarkdown("**")
  tooltip.appendText(subjectLabel(run))
  tooltip.appendMarkdown("**\n\n")

  for (const criterion of run.criteria) {
    tooltip.appendMarkdown("- ")
    tooltip.appendText(criterion.name)

    if (!criterion.completed) {
      tooltip.appendMarkdown(" ")
      tooltip.appendText(vscode.l10n.t("(not finished)"))
    }

    tooltip.appendMarkdown("\n")
  }

  return tooltip
}

const runItem = (folder: FolderRef, entry: RunEntry): vscode.TreeItem => {
  const item = new vscode.TreeItem(startLabel(entry), vscode.TreeItemCollapsibleState.None)
  item.contextValue = "run"
  item.id = `${folder.key}#${entry.directory}`

  if (entry.status === "incomplete") {
    item.description = vscode.l10n.t("Incomplete")
    item.tooltip = vscode.l10n.t("results.sarif is missing. The review may still be running, or it was abandoned.")
    item.iconPath = new vscode.ThemeIcon("circle-large-outline")

    return item
  }

  if (entry.status === "invalid") {
    item.description = entry.newerFormat ? vscode.l10n.t("Newer format") : vscode.l10n.t("Could not load")
    item.tooltip = entry.newerFormat ? vscode.l10n.t("Update Swarm Review to open this review.") : entry.reason
    item.iconPath = new vscode.ThemeIcon("error")

    return item
  }

  const { run } = entry
  const files = filesWithFindings(run).length
  item.description = `${kindLabel(run)} · ${vscode.l10n.t("{0} findings / {1} files", run.findings.length, files)}${
    run.successful ? "" : ` · ${vscode.l10n.t("Stopped")}`
  }`
  item.tooltip = runTooltip(run)
  item.iconPath = new vscode.ThemeIcon(run.successful ? "checklist" : "warning")
  item.collapsibleState = run.findings.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None

  return item
}

const findingLabel = (entry: CompleteEntry, finding: Finding): string => {
  const criterion = entry.run.criteria.find((candidate) => candidate.id === finding.criterionId)

  return `${criterion?.name ?? finding.criterionId}: ${finding.message.split("\n")[0] ?? ""}`
}

const levelIcon = { error: "error", warning: "warning", note: "info" } as const

const runNodes = (group: FolderRuns): ReadonlyArray<HistoryNode> =>
  group.runs.map((entry) => ({ kind: "run", folder: group.folder, entry }))

const childrenOf = (cache: RunCache, node: HistoryNode | undefined): ReadonlyArray<HistoryNode> => {
  if (node === undefined) {
    const [only, ...rest] = cache.all

    return only !== undefined && rest.length === 0 ? runNodes(only) : cache.all.map((group) => ({ kind: "workspace", group }))
  }

  switch (node.kind) {
    case "workspace":
      return runNodes(node.group)
    case "run":
      return node.entry.status === "complete"
        ? children(node.entry, buildTree(fileValues(node.folder, node.entry.directory, node.entry.run)))
        : []
    case "folder":
      return children(node.entry, node.children)
    case "file":
      return node.value.findings
        .toSorted((left, right) => left.region.startLine - right.region.startLine)
        .map((finding) => ({ kind: "finding", entry: node.entry, finding, target: node.value.target }))
    case "finding":
      break
  }

  return []
}

const findingItem = (node: Extract<HistoryNode, { kind: "finding" }>): vscode.TreeItem => {
  const item = new vscode.TreeItem(findingLabel(node.entry, node.finding), vscode.TreeItemCollapsibleState.None)
  item.description = vscode.l10n.t("line {0}", node.finding.region.startLine)
  item.tooltip = new vscode.MarkdownString(node.finding.message)
  item.iconPath = new vscode.ThemeIcon(levelIcon[node.finding.level])
  item.command = { command: OPEN_COMMAND, title: vscode.l10n.t("Open"), arguments: [{ ...node.target, finding: node.finding.guid }] }

  return item
}

const treeItem = (node: HistoryNode): vscode.TreeItem => {
  switch (node.kind) {
    case "workspace": {
      const item = new vscode.TreeItem(node.group.folder.name, vscode.TreeItemCollapsibleState.Expanded)
      item.id = node.group.folder.key
      item.iconPath = new vscode.ThemeIcon("root-folder")

      return item
    }

    case "run":
      return runItem(node.folder, node.entry)
    case "folder": {
      const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded)
      item.iconPath = vscode.ThemeIcon.Folder

      return item
    }

    case "file": {
      const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded)
      item.iconPath = vscode.ThemeIcon.File
      item.resourceUri = vscode.Uri.from({ scheme: "untitled", path: node.name })
      item.description = fileDescription(node.value)
      item.command = { command: OPEN_COMMAND, title: vscode.l10n.t("Open"), arguments: [node.value.target] }

      return item
    }

    case "finding":
      break
  }

  return findingItem(node)
}

export const historyTreeProvider = (cache: RunCache): vscode.TreeDataProvider<HistoryNode> & vscode.Disposable => {
  const changed = new vscode.EventEmitter<void>()

  const subscription = cache.onDidChange(() => {
    changed.fire()
  })

  return {
    onDidChangeTreeData: changed.event,
    getChildren: (node) => [...childrenOf(cache, node)],
    getTreeItem: treeItem,
    dispose: () => {
      subscription.dispose()
      changed.dispose()
    }
  }
}
