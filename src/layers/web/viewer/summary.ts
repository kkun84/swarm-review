import type { Html } from "effect/ui/html"
import { openCount } from "../../../core/replies.ts"
import type { ReviewRun } from "../../../core/review-run.ts"
import { runOverview } from "../../../core/run-overview.ts"
import { Time } from "./parts.ts"
import type { Texts } from "./texts.ts"

export const Summary = <M>(h: Html.H<M>, texts: Texts, run: ReviewRun) => {
  const overview = runOverview(run)

  return h.section
    .class("summary")
    .attr("aria-label", texts.overview)
    .children(
      !overview.successful && h.p.class("warn").children(texts.stopped),
      h.p.class("need").children(overview.findings === 0 ? texts.noFindings : texts.needAction(openCount(run))),
      overview.findings > 0 && h.p.children(texts.counts(overview.findings, overview.files.length)),
      overview.findings > 0 && h.p.children(texts.levels(overview.levels)),
      h.p.children(texts.kind[overview.kind], " · ", texts.started, " ", Time(h, overview.startTime)),
      h.details.children(
        h.summary(texts.criteria(overview.rules.length)),
        h.ul(
          overview.rules.map((rule) =>
            h.li
              .key(rule.id)
              .children(
                rule.title,
                " ",
                h.span.class("count").children(texts.criterionFindings(rule.findings)),
                rule.completed === false && h.span.class("unfinished").children(` ${texts.notFinished}`)
              )
          )
        )
      )
    )
}
