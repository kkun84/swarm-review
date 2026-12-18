import * as vscode from "vscode"
import type { Anchor } from "../../../core/anchor.ts"
import { fixDiff } from "../../../core/fix.ts"
import { replyState, replyText, type FindingState, type Reply } from "../../../core/finding-response.ts"
import { criterionOf, lineSpan, stateOf, type Finding, type Level, type ReviewRun } from "../../../core/review-run.ts"
import { artifactContents, type PlacedFinding, type TextRange } from "../../../core/run-view.ts"

export interface FindingTarget {
  readonly source: string
  readonly folder: string | undefined
  readonly guid: string
  readonly run: ReviewRun
}

const toRange = (range: TextRange): vscode.Range =>
  new vscode.Range(range.startLine, range.startCharacter, range.endLine, range.endCharacter)

const LEVEL_COLORS: ReadonlyArray<readonly [level: Level, color: string]> = [
  ["error", "editorError.foreground"],
  ["warning", "editorWarning.foreground"],
  ["note", "editorInfo.foreground"]
]

interface RangeDecorations {
  readonly disposable: vscode.Disposable
  readonly show: (editor: vscode.TextEditor, placed: ReadonlyArray<PlacedFinding>) => void
}

export const rangeDecorations = (): RangeDecorations => {
  const types = LEVEL_COLORS.map(
    ([level, color]) =>
      [
        level,
        vscode.window.createTextEditorDecorationType({
          backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground"),
          borderColor: new vscode.ThemeColor(color),
          borderStyle: "none none dotted none",
          borderWidth: "1px"
        })
      ] as const
  )

  return {
    disposable: vscode.Disposable.from(...types.map(([, type]) => type)),
    show: (editor, placed) => {
      for (const [level, type] of types) {
        editor.setDecorations(
          type,
          placed.filter((item) => item.finding.level === level).map((item) => toRange(item.range))
        )
      }
    }
  }
}

const levelLabel = (finding: Finding): string =>
  ({ error: vscode.l10n.t("Error"), warning: vscode.l10n.t("Warning"), note: vscode.l10n.t("Note") })[finding.level]

const stateLabel = (state: FindingState): string =>
  ({
    open: vscode.l10n.t({ message: "Open", comment: "finding state" }),
    completed: vscode.l10n.t("Closed as completed"),
    not_planned: vscode.l10n.t("Closed as not planned")
  })[state]

const changeLabel = (state: FindingState): string =>
  ({
    open: vscode.l10n.t("Reopened"),
    completed: vscode.l10n.t({ message: "Closed as completed", comment: "state change" }),
    not_planned: vscode.l10n.t({ message: "Closed as not planned", comment: "state change" })
  })[state]

const withFix = (body: vscode.MarkdownString, run: ReviewRun, finding: Finding): vscode.MarkdownString =>
  finding.fix === undefined
    ? body
    : body
        .appendText(`\n\n${vscode.l10n.t("Suggested change: {0}", finding.fix.description)}\n`)
        .appendCodeblock(fixDiff(artifactContents(run, finding.artifactIndex), lineSpan(finding.region), finding.fix).join("\n"), "diff")

const findingComment = (run: ReviewRun, placed: PlacedFinding): vscode.Comment => {
  const { finding } = placed

  return {
    author: { name: run.tool.name },
    body: withFix(new vscode.MarkdownString().appendText(finding.message), run, finding),
    mode: vscode.CommentMode.Preview,
    label: `${levelLabel(finding)} · ${stateLabel(stateOf(finding))}`,
    timestamp: new Date(run.endTime)
  }
}

const replyComment = (reply: Reply): vscode.Comment => {
  const state = replyState(reply)

  return {
    author: { name: reply.author.name },
    body: new vscode.MarkdownString().appendText(replyText(reply)),
    mode: vscode.CommentMode.Preview,
    label: [...(reply.author.kind === "agent" ? [vscode.l10n.t("Agent")] : []), ...(state === undefined ? [] : [changeLabel(state)])].join(
      " · "
    ),
    timestamp: new Date(reply.time)
  }
}

const anchorLabel = (anchor?: Anchor): ReadonlyArray<string> =>
  anchor === undefined
    ? []
    : {
        current: [],
        outdated: [vscode.l10n.t("Outdated")],
        deleted: [vscode.l10n.t("Outdated (file deleted)")]
      }[anchor.kind]

const anchorContext = (finding: Finding, anchor?: Anchor): ReadonlyArray<string> => [
  ...(anchor === undefined || anchor.kind === "deleted" ? [] : ["inWorkspace"]),
  ...(finding.fix !== undefined && anchor?.kind === "current" ? ["fixable"] : [])
]

const sentComments = new WeakMap<vscode.CommentThread, string>()

const commentsKey = (run: ReviewRun, placed: PlacedFinding): string =>
  JSON.stringify([
    run.tool.name,
    run.endTime,
    placed.finding.message,
    placed.finding.region,
    placed.finding.fix,
    stateOf(placed.finding),
    placed.finding.replies
  ])

const commentsOf = (run: ReviewRun, placed: PlacedFinding): Array<vscode.Comment> => [
  findingComment(run, placed),
  ...placed.finding.replies.map((reply) => replyComment(reply))
]

const criterionContext = (run: ReviewRun, finding: Finding): ReadonlyArray<string> =>
  criterionOf(run, finding.ruleId) === undefined ? [] : ["criterion"]

const describeThread = (thread: vscode.CommentThread, run: ReviewRun, placed: PlacedFinding, anchor?: Anchor): void => {
  const state = stateOf(placed.finding)
  const label = [placed.rule, ...anchorLabel(anchor)].join(" · ")
  const contextValue = [state, ...anchorContext(placed.finding, anchor), ...criterionContext(run, placed.finding)].join(" ")
  const resolved = state === "open" ? vscode.CommentThreadState.Unresolved : vscode.CommentThreadState.Resolved

  if (thread.label !== label) thread.label = label

  if (thread.contextValue !== contextValue) thread.contextValue = contextValue

  if (thread.state !== resolved) thread.state = resolved
}

export const updateThread = (thread: vscode.CommentThread, run: ReviewRun, placed: PlacedFinding, anchor?: Anchor): void => {
  const key = commentsKey(run, placed)
  const nextRange = toRange(placed.range)

  if (thread.range === undefined || !thread.range.isEqual(nextRange)) {
    thread.range = nextRange
  }

  if (sentComments.get(thread) !== key) {
    thread.comments = commentsOf(run, placed)
    sentComments.set(thread, key)
  }

  describeThread(thread, run, placed, anchor)
}

export const createThread = (
  controller: vscode.CommentController,
  uri: vscode.Uri,
  run: ReviewRun,
  placed: PlacedFinding,
  anchor?: Anchor
): vscode.CommentThread => {
  const thread = controller.createCommentThread(uri, toRange(placed.range), commentsOf(run, placed))

  sentComments.set(thread, commentsKey(run, placed))
  thread.collapsibleState =
    stateOf(placed.finding) === "open" ? vscode.CommentThreadCollapsibleState.Expanded : vscode.CommentThreadCollapsibleState.Collapsed
  describeThread(thread, run, placed, anchor)

  return thread
}
