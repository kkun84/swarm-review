import * as vscode from "vscode"
import type { DiffBaseline, DiffState, DiffStatus, ReviewKind, ReviewRun, Target } from "../../../core/review-run.ts"
import { runIdTime } from "../../../core/run-id.ts"
import { runOverview, type Duration, type RunOverview, type ScopeOverview } from "../../../core/run-overview.ts"
import { localTimeLabel } from "../../../core/local-time.ts"
import type { FileFindings } from "../../../core/run-view.ts"
import type { RunEntry } from "../../../services/history.ts"
import { filesLabel, findingsInFilesLabel, levelsLabel, needActionLabel } from "./counts.ts"
import { artifactLocation } from "./document-uri.ts"

const kindLabel = (kind: ReviewKind): string => ({ paths: vscode.l10n.t("Files"), diff: vscode.l10n.t("Diff") })[kind]

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")

const timeLabel = (time: string): string => localTimeLabel(new Date(time))

export const startLabel = (entry: RunEntry): string => {
  if (entry.status === "complete") return timeLabel(entry.run.startTime)

  const time = runIdTime(entry.id)

  return time === undefined ? entry.id : localTimeLabel(time)
}

const fact = (label: string, value: string): string => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`

const durationLabel = ({ hours, minutes, seconds }: Duration): string => {
  if (hours > 0) return vscode.l10n.t("{0} h {1} min {2} s", hours, minutes, seconds)

  return minutes > 0 ? vscode.l10n.t("{0} min {1} s", minutes, seconds) : vscode.l10n.t("{0} s", seconds)
}

const facts = (overview: RunOverview, file: string): string =>
  `<dl>${[
    fact(vscode.l10n.t("Kind"), kindLabel(overview.kind)),
    fact(vscode.l10n.t("Status"), overview.successful ? vscode.l10n.t("Finished") : vscode.l10n.t("Stopped")),
    fact(vscode.l10n.t("Started"), timeLabel(overview.startTime)),
    fact(vscode.l10n.t("Ended"), timeLabel(overview.endTime)),
    ...(overview.duration === undefined ? [] : [fact(vscode.l10n.t("Duration"), durationLabel(overview.duration))]),
    fact(vscode.l10n.t("Tool"), `${overview.tool.name} ${overview.tool.version}`),
    fact(vscode.l10n.t("Result file"), file)
  ].join("")}</dl>`

const targetLabel = (target: Target): string => {
  if (target.path === "") return "."

  return target.directory ? `${target.path}/` : target.path
}

const statusLabel = (status: DiffStatus): string =>
  ({
    added: vscode.l10n.t("Added"),
    modified: vscode.l10n.t("Modified"),
    renamed: vscode.l10n.t("Renamed"),
    copied: vscode.l10n.t("Copied"),
    deleted: vscode.l10n.t("Deleted")
  })[status]

type StateField = (state: DiffBaseline | DiffState) => string | undefined

const STATE_FIELDS: ReadonlyArray<readonly [label: () => string, value: StateField]> = [
  [() => vscode.l10n.t("Name"), (state) => state.label],
  [() => vscode.l10n.t("Revision"), (state) => state.revision?.revisionId],
  [() => vscode.l10n.t("Branch"), (state) => state.revision?.branch],
  [() => vscode.l10n.t("Repository"), (state) => state.revision?.repositoryUri],
  [
    () => vscode.l10n.t("Working tree"),
    (state) => ("workingTree" in state ? targetLabel({ path: state.workingTree, directory: true }) : undefined)
  ]
]

const headerCell = (cell: string): string => (cell === "" ? "<td></td>" : `<th scope="col">${cell}</th>`)

const bodyRow = ([first = "", ...rest]: ReadonlyArray<string>, rowHeaders: boolean): string =>
  `<tr>${rowHeaders ? `<th scope="row">${first}</th>` : `<td>${first}</td>`}${rest.map((cell) => `<td>${cell}</td>`).join("")}</tr>`

const htmlTable = (headers: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>, rowHeaders = false): string =>
  `<table><thead><tr>${headers.map((cell) => headerCell(cell)).join("")}</tr></thead><tbody>${rows
    .map((row) => bodyRow(row, rowHeaders))
    .join("")}</tbody></table>`

const comparedStates = (before: DiffBaseline, after: DiffState): string =>
  htmlTable(
    ["", escapeHtml(vscode.l10n.t("Before")), escapeHtml(vscode.l10n.t("After"))],
    STATE_FIELDS.flatMap(([label, value]) => {
      const sides = [value(before), value(after)]

      return sides.every((side) => side === undefined) ? [] : [[escapeHtml(label()), ...sides.map((side) => escapeHtml(side ?? ""))]]
    }),
    true
  )

const scopeSection = (scope: ScopeOverview): string =>
  scope.kind === "paths"
    ? `<h2>${escapeHtml(vscode.l10n.t("Reviewed targets"))}</h2><ul>${scope.targets
        .map((target) => `<li>${escapeHtml(targetLabel(target))}</li>`)
        .join("")}</ul>`
    : `<h2>${escapeHtml(vscode.l10n.t("Compared states"))}</h2>${comparedStates(scope.before, scope.after)}`

const findingsSection = (overview: RunOverview, run: ReviewRun): string =>
  `<h2>${escapeHtml(vscode.l10n.t("Findings"))}</h2>${
    overview.findings === 0
      ? `<p>${escapeHtml(vscode.l10n.t("No findings"))}</p>`
      : `<p><strong>${escapeHtml(needActionLabel(run))}</strong></p><p>${escapeHtml(
          vscode.l10n.t("{0} ({1})", findingsInFilesLabel(overview.findings, overview.files.length), levelsLabel(overview.levels))
        )}</p>`
  }`

const canOpen = (run: ReviewRun, file: FileFindings): boolean => {
  if (file.pair !== undefined) return run.kind === "diff" && run.diff.pairs[file.pair] !== undefined

  return file.artifact !== undefined && artifactLocation(run, file.artifact) !== undefined
}

export const firstLine = (file: FileFindings): number | undefined =>
  file.findings.length === 0 ? undefined : Math.min(...file.findings.map((finding) => finding.region.startLine))

const fileLabel = (file: { readonly path: string; readonly from?: string }): string =>
  escapeHtml(file.from === undefined ? file.path : `${file.path} ← ${file.from}`)

const fileLink = (overview: RunOverview, run: ReviewRun, at: number | undefined, label: string): string => {
  const file = at === undefined ? undefined : overview.files[at]

  return file !== undefined && canOpen(run, file) ? `<a href="#" data-file="${at}">${label}</a>` : label
}

const changeHeader = (overview: RunOverview): ReadonlyArray<string> => (overview.kind === "diff" ? [vscode.l10n.t("Change")] : [])

const changeCell = (overview: RunOverview, status: DiffStatus | undefined): ReadonlyArray<string> =>
  overview.kind === "diff" ? [status === undefined ? "" : escapeHtml(statusLabel(status))] : []

const findingsCell = (count: number): string =>
  count === 0 ? `<span class="clean">✓ ${escapeHtml(vscode.l10n.t("No findings"))}</span>` : String(count)

const reviewedSection = (overview: RunOverview, run: ReviewRun): string => {
  const clean = overview.reviewed.filter((file) => file.findings === 0).length
  const header = [vscode.l10n.t("File"), ...changeHeader(overview), vscode.l10n.t("Findings")]

  const summaryLine = `<p>${escapeHtml(
    vscode.l10n.t(
      "{0} ({1} with findings, {2} without findings)",
      filesLabel(overview.reviewed.length),
      overview.reviewed.length - clean,
      clean
    )
  )}</p>`

  return `<h2>${escapeHtml(vscode.l10n.t("Reviewed files"))}</h2>${summaryLine}${
    overview.reviewed.length === 0
      ? ""
      : htmlTable(
          header.map((cell) => escapeHtml(cell)),
          overview.reviewed.map((file) => [
            fileLink(overview, run, file.file, fileLabel(file)),
            ...changeCell(overview, file.status),
            findingsCell(file.findings)
          ])
        )
  }`
}

const unreviewedSection = (overview: RunOverview, run: ReviewRun): string => {
  if (overview.unreviewed.length === 0) return ""

  const header = [vscode.l10n.t("File"), ...changeHeader(overview), vscode.l10n.t("Findings")]

  return `<h2>${escapeHtml(vscode.l10n.t("Other files with findings"))}</h2>${htmlTable(
    header.map((cell) => escapeHtml(cell)),
    overview.unreviewed.flatMap((at) => {
      const file = overview.files[at]

      return file === undefined
        ? []
        : [[fileLink(overview, run, at, fileLabel(file)), ...changeCell(overview, file.status), String(file.findings.length)]]
    })
  )}`
}

const ruleTitle = (overview: RunOverview, rule: RunOverview["rules"][number], at: number): string =>
  overview.hasCriteria ? `<a href="#" data-criterion="${at}">${escapeHtml(rule.title)}</a>` : escapeHtml(rule.title)

const statusCell = (completed: boolean | undefined): ReadonlyArray<string> =>
  completed === undefined ? [] : [escapeHtml(completed ? vscode.l10n.t("Finished") : vscode.l10n.t("Not finished"))]

const criteriaSection = (overview: RunOverview): string =>
  `<h2>${escapeHtml(vscode.l10n.t("Criteria"))}</h2>${htmlTable(
    [vscode.l10n.t("Criterion"), "ID", vscode.l10n.t("Findings"), ...(overview.hasCriteria ? [vscode.l10n.t("Status")] : [])].map(
      (header) => escapeHtml(header)
    ),
    overview.rules.map((rule, at) => [
      ruleTitle(overview, rule, at),
      escapeHtml(rule.id),
      String(rule.findings),
      ...statusCell(rule.completed)
    ])
  )}`

const completeBody = (run: ReviewRun, file: string): string => {
  const overview = runOverview(run)

  return [
    `<h1>${escapeHtml(overview.subject)}</h1>`,
    overview.successful
      ? ""
      : `<p class="warn">${escapeHtml(vscode.l10n.t("This review stopped before it finished. Findings of unfinished criteria are missing."))}</p>`,
    facts(overview, file),
    scopeSection(overview.scope),
    findingsSection(overview, run),
    reviewedSection(overview, run),
    unreviewedSection(overview, run),
    criteriaSection(overview)
  ].join("")
}

const invalidBody = (entry: Extract<RunEntry, { status: "invalid" }>): string =>
  [
    `<h1>${escapeHtml(vscode.l10n.t("Review {0} could not be loaded", startLabel(entry)))}</h1>`,
    `<dl>${fact(vscode.l10n.t("Result file"), entry.file)}</dl>`,
    `<h2>${escapeHtml(vscode.l10n.t("Reason"))}</h2>`,
    `<pre><code>${escapeHtml(entry.reason)}</code></pre>`
  ].join("")

const STYLE =
  "body{max-width:960px;margin:0 auto;padding:16px 24px 32px;color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);font:var(--vscode-font-size)/1.6 var(--vscode-font-family)}h1,h2{font-weight:600;line-height:1.3;border-bottom:1px solid var(--vscode-panel-border);padding-bottom:4px}h1{font-size:1.6em;margin:0 0 12px}h2{font-size:1.25em;margin:24px 0 8px}ul{margin:8px 0;padding-left:22px}p,table,pre,dl{margin:8px 0}dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px}dt{font-weight:600}dd{margin:0;overflow-wrap:anywhere}.warn{padding:8px 12px;border:1px solid var(--vscode-inputValidation-warningBorder);background:var(--vscode-inputValidation-warningBackground);color:var(--vscode-inputValidation-warningForeground,inherit)}a{color:var(--vscode-textLink-foreground);text-decoration:none}a:hover,a:focus{color:var(--vscode-textLink-activeForeground);text-decoration:underline}a:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}table{border-collapse:collapse}th,td{border:1px solid var(--vscode-panel-border);padding:6px 12px;text-align:left;vertical-align:top;overflow-wrap:anywhere}pre,code{font-family:var(--vscode-editor-font-family)}pre{padding:12px;overflow:auto;background:var(--vscode-textCodeBlock-background)}.clean{color:var(--vscode-testing-iconPassed)}"

const SCRIPT =
  'const v=acquireVsCodeApi();addEventListener("click",e=>{const a=e.target instanceof Element&&e.target.closest("a[data-file],a[data-criterion]");if(a){e.preventDefault();v.postMessage(a.dataset.file?{file:+a.dataset.file}:{criterion:+a.dataset.criterion})}})'

export const overviewHtml = (entry: RunEntry, nonce: string): string => {
  const body = entry.status === "complete" ? completeBody(entry.run, entry.file) : invalidBody(entry)
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';`

  return `<!doctype html><html lang="${escapeHtml(vscode.env.language)}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>${escapeHtml(startLabel(entry))}</title><style>${STYLE}</style></head><body>${body}<script nonce="${nonce}">${SCRIPT}</script></body></html>`
}
