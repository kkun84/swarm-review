import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { lineSpan, stateOf, type DiffPair, type Finding as RunFinding, type ReviewRun } from "../../../core/review-run.ts"
import { artifactContents, pairView, placeFindings, type PlacedFinding } from "../../../core/run-view.ts"
import { splitLines } from "../../../core/text.ts"
import { diffRows, type DiffRow } from "./diff-rows.ts"
import { lineSegments } from "./text-marks.ts"
import type { Texts } from "./texts.ts"

const linesOf = (run: ReviewRun, artifact: number | null): ReadonlyArray<string> =>
  artifact === null ? [] : splitLines(artifactContents(run, artifact))

const placedOf = (run: ReviewRun, artifact: number | null): ReadonlyArray<PlacedFinding> =>
  artifact === null ? [] : placeFindings(run, artifact)

const lastLine = (item: PlacedFinding): number => lineSpan(item.finding.region).endLine - 1

const endingOn = (placed: ReadonlyArray<PlacedFinding>, line: number): ReadonlyArray<PlacedFinding> =>
  placed.filter((item) => lastLine(item) === line)

const flaggedLines = (placed: ReadonlyArray<PlacedFinding>): ReadonlySet<number> =>
  new Set(placed.flatMap((item) => Array.from({ length: lastLine(item) - item.range.startLine + 1 }, (_, at) => item.range.startLine + at)))

const lineNumber = (line: number | null): string => (line === null ? "" : String(line + 1))

export type Discuss<M> = (finding: RunFinding) => View.Content<M>

export const findingId = (guid: string): string => `finding-${guid}`

export const linesLabel = (texts: Texts, finding: RunFinding): string => {
  const span = lineSpan(finding.region)

  return texts.lines(span.startLine, span.endLine)
}

const Finding = <M>(h: Html.H<M>, texts: Texts, placed: PlacedFinding, discuss: Discuss<M>) => {
  const { finding } = placed
  const state = stateOf(finding)

  return h.article
    .key(finding.guid)
    .attr("id", findingId(finding.guid))
    .class(`finding level-${finding.level}`, state !== "open" && "closed")
    .children(
      h.header
        .class("finding-head")
        .children(
          h.h3.children(h.span.class("level").children(texts.level[finding.level]), " ", placed.rule),
          " ",
          h.span.class("where").children(linesLabel(texts, finding)),
          " ",
          h.span.class(`state state-${state}`).children(texts.state[state])
        ),
      h.p.class("message").children(finding.message),
      discuss(finding)
    )
}

const FindingRow = <M>(
  h: Html.H<M>,
  texts: Texts,
  placed: ReadonlyArray<PlacedFinding>,
  discuss: Discuss<M>,
  key: string,
  columns: number
) =>
  placed.length === 0
    ? null
    : h.tr
        .key(`${key}-findings`)
        .class("finding-row")
        .children(
          h.td
            .attr("colspan", String(columns))
            .children(h.div.class("findings").children(placed.map((item) => Finding(h, texts, item, discuss))))
        )

const Code = <M>(h: Html.H<M>, text: string, line: number | null, placed: ReadonlyArray<PlacedFinding>) =>
  h.td.class("code").children(
    (line === null
      ? [{ text, marked: false }]
      : lineSegments(
          text,
          line,
          placed.map((item) => item.range)
        )
    ).map((segment) => (segment.marked ? h.mark(segment.text) : segment.text))
  )

interface Table<M, C extends View.Children<M>> {
  readonly placed: ReadonlyArray<PlacedFinding>
  readonly discuss: Discuss<M>
  readonly columns: ReadonlyArray<string>
  readonly rows: C
}

const CodeTable = <M, C extends View.Children<M>>(h: Html.H<M>, texts: Texts, table: Table<M, C>) =>
  h.div.class("code-view").children(
    h.table
      .class("lines")
      .attr("aria-label", texts.code)
      .children(
        h.thead(h.tr(table.columns.map((name) => h.th.key(name).attr("scope", "col").children(h.span.class("sr").children(name))))),
        h.tbody.children(table.rows)
      )
  )

export const FileCode = <M>(h: Html.H<M>, texts: Texts, run: ReviewRun, artifact: number, discuss: Discuss<M>) => {
  const placed = placedOf(run, artifact)
  const flagged = flaggedLines(placed)

  return CodeTable(h, texts, {
    placed,
    discuss,
    columns: [texts.column.line, texts.column.code],
    rows: linesOf(run, artifact).flatMap((text, line) => [
      h.tr
        .key(`line-${line}`)
        .class(flagged.has(line) && "flagged")
        .children(h.td.class("num").children(lineNumber(line)), Code(h, text, line, placed)),
      FindingRow(h, texts, endingOn(placed, line), discuss, `line-${line}`, 2)
    ])
  })
}

const DiffLine = <M>(h: Html.H<M>, row: DiffRow, at: number, placed: ReadonlyArray<PlacedFinding>, flagged: boolean) =>
  h.tr
    .key(`row-${at}`)
    .class(row.kind, flagged && "flagged")
    .children(
      h.td.class("num").children(lineNumber(row.before)),
      h.td.class("num").children(lineNumber(row.after)),
      h.td.class("sign").children({ context: " ", added: "+", removed: "-" }[row.kind]),
      Code(h, row.text, row.after, placed)
    )

export const PairCode = <M>(h: Html.H<M>, texts: Texts, run: ReviewRun, pair: DiffPair, discuss: Discuss<M>) => {
  const view = pairView(run, pair)
  const placed = placedOf(run, view.after.artifact)
  const flagged = flaggedLines(placed)

  return CodeTable(h, texts, {
    placed,
    discuss,
    columns: [texts.column.before, texts.column.after, texts.column.change, texts.column.code],
    rows: diffRows(linesOf(run, view.before.artifact), linesOf(run, view.after.artifact)).flatMap((row, at) => [
      DiffLine(h, row, at, placed, row.after !== null && flagged.has(row.after)),
      row.after === null ? null : FindingRow(h, texts, endingOn(placed, row.after), discuss, `row-${at}`, 4)
    ])
  })
}
