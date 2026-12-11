import * as vscode from "vscode"
import { buildTree, type TreeNode } from "../../../core/file-tree.ts"
import type { Finding, ReviewRun } from "../../../core/review-run.ts"
import { runIdTime } from "../../../core/run-id.ts"
import type { RunEntry } from "../../../services/history.ts"
import type { RunCache } from "./run-cache.ts"

/** ツリーで開くファイル。差分レビューでは`pair`、それ以外では`artifact`を持つ。 */
export interface FileTarget {
  readonly directory: string
  readonly artifact?: number
  readonly pair?: number
}

type CompleteEntry = Extract<RunEntry, { status: "complete" }>

export type HistoryNode =
  | { readonly kind: "run"; readonly entry: RunEntry }
  | { readonly kind: "folder"; readonly entry: CompleteEntry; readonly name: string; readonly children: ReadonlyArray<TreeNode<FileValue>> }
  | { readonly kind: "file"; readonly entry: CompleteEntry; readonly name: string; readonly value: FileValue }
  | { readonly kind: "finding"; readonly entry: CompleteEntry; readonly finding: Finding; readonly target: FileTarget }

interface FileValue {
  readonly target: FileTarget
  readonly findings: ReadonlyArray<Finding>
}

const OPEN_COMMAND = "swarmReview.open"

const fileValues = (directory: string, run: ReviewRun): ReadonlyArray<{ readonly path: string; readonly value: FileValue }> => {
  const findingsOf = (indexes: ReadonlyArray<number | null>): ReadonlyArray<Finding> =>
    run.findings.filter((finding) => indexes.includes(finding.artifactIndex))
  if (run.diff !== undefined) {
    return run.diff.pairs
      .map((pair, at) => ({ path: pair.path, value: { target: { directory, pair: at }, findings: findingsOf([pair.before, pair.after]) } }))
      .filter((file) => file.value.findings.length > 0)
  }
  return run.artifacts
    .map((artifact, at) => ({ path: artifact.originalPath, value: { target: { directory, artifact: at }, findings: findingsOf([at]) } }))
    .filter((file) => file.value.findings.length > 0)
}

const children = (entry: CompleteEntry, nodes: ReadonlyArray<TreeNode<FileValue>>): ReadonlyArray<HistoryNode> =>
  nodes.map((node) =>
    node.kind === "folder"
      ? { kind: "folder", entry, name: node.name, children: node.children }
      : { kind: "file", entry, name: node.name, value: node.value }
  )

const kindLabel = (run: ReviewRun): string =>
  ({ file: vscode.l10n.t("File"), folder: vscode.l10n.t("Folder"), diff: vscode.l10n.t("Diff") })[run.kind]

const pad = (value: number): string => String(value).padStart(2, "0")

/** 開始時刻を地方時で表示する。 */
const startLabel = (entry: RunEntry): string => {
  const time = entry.status === "complete" ? new Date(entry.run.startTime) : runIdTime(entry.id)
  if (time === undefined || Number.isNaN(time.getTime())) {
    return entry.id
  }
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}

const runItem = (entry: RunEntry): vscode.TreeItem => {
  const item = new vscode.TreeItem(startLabel(entry), vscode.TreeItemCollapsibleState.None)
  item.contextValue = "run"
  item.id = entry.directory
  if (entry.status === "incomplete") {
    item.description = vscode.l10n.t("Incomplete")
    item.tooltip = vscode.l10n.t("results.sarif is missing. The review may still be running.")
    item.iconPath = new vscode.ThemeIcon("loading~spin")
    return item
  }
  if (entry.status === "invalid") {
    item.description = vscode.l10n.t("Could not load")
    item.tooltip = entry.reason
    item.iconPath = new vscode.ThemeIcon("error")
    return item
  }
  const { run } = entry
  const files = new Set(run.findings.map((finding) => finding.artifactIndex)).size
  item.description = `${kindLabel(run)} · ${vscode.l10n.t("{0} findings / {1} files", run.findings.length, files)}${
    run.successful ? "" : ` · ${vscode.l10n.t("Stopped")}`
  }`
  item.tooltip = new vscode.MarkdownString(
    [`**${run.targets.join(", ")}**`, "", ...run.criteria.map((criterion) => `- ${criterion.name}`)].join("\n")
  )
  item.iconPath = new vscode.ThemeIcon(run.successful ? "checklist" : "warning")
  item.collapsibleState = run.findings.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
  return item
}

const findingLabel = (entry: CompleteEntry, finding: Finding): string => {
  const criterion = entry.run.criteria.find((candidate) => candidate.id === finding.criterionId)
  return `${criterion?.name ?? finding.criterionId}: ${finding.message.split("\n")[0] ?? ""}`
}

const levelIcon = { error: "error", warning: "warning", note: "info" } as const

const childrenOf = (cache: RunCache, node: HistoryNode | undefined): ReadonlyArray<HistoryNode> => {
  if (node === undefined) {
    return cache.all.map((entry) => ({ kind: "run", entry }))
  }
  if (node.kind === "run") {
    return node.entry.status === "complete" ? children(node.entry, buildTree(fileValues(node.entry.directory, node.entry.run))) : []
  }
  if (node.kind === "folder") {
    return children(node.entry, node.children)
  }
  if (node.kind === "file") {
    const { entry, value } = node
    return value.findings
      .toSorted((left, right) => left.region.startLine - right.region.startLine)
      .map((finding) => ({ kind: "finding", entry, finding, target: value.target }))
  }
  return []
}

const treeItem = (node: HistoryNode): vscode.TreeItem => {
  if (node.kind === "run") {
    return runItem(node.entry)
  }
  if (node.kind === "folder") {
    const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded)
    item.iconPath = vscode.ThemeIcon.Folder
    return item
  }
  if (node.kind === "file") {
    const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded)
    item.iconPath = vscode.ThemeIcon.File
    item.resourceUri = vscode.Uri.from({ scheme: "untitled", path: node.name })
    item.description = String(node.value.findings.length)
    item.command = { command: OPEN_COMMAND, title: vscode.l10n.t("Open"), arguments: [node.value.target] }
    return item
  }
  const item = new vscode.TreeItem(findingLabel(node.entry, node.finding), vscode.TreeItemCollapsibleState.None)
  item.description = vscode.l10n.t("line {0}", node.finding.region.startLine)
  item.tooltip = new vscode.MarkdownString(node.finding.message)
  item.iconPath = new vscode.ThemeIcon(levelIcon[node.finding.level])
  item.command = { command: OPEN_COMMAND, title: vscode.l10n.t("Open"), arguments: [{ ...node.target, finding: node.finding.guid }] }
  return item
}

/** 履歴ツリーの中身。キャッシュが変わったら作り直す。 */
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
