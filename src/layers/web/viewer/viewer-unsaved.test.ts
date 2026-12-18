import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlCommand } from "effect/ui/html"
import { HtmlScene } from "effect/ui/html/testing"
import { findingGuid, sampleSarif } from "../../test/runs.ts"
import { button, focused, nameBox, pasteBox, replyBox, show, text } from "./locators.ts"
import { Viewer } from "./viewer.ts"
import { CopyTarget, CopyText, ExpireCopyNotice, LEAVE_GUARD, StampReply, ViewerMessage } from "./viewer-model.ts"

const guid = findingGuid(0)
const time = "2026-12-13T01:00:00.000Z"
const notSaved = text("返信はこのページの中だけにあります。レビュー結果をコピーして持ち帰ってください。")
const question = text("コピーしていない返信と書きかけの返信は消えます。別のレビュー結果を貼り付けますか?")

describe("Viewerで持ち帰っていない返信を守る", () => {
  it.effect("書きかけの返信か、コピーしていない返信がある間だけ、ページを離れる前に確かめる", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      expect(s.subscriptions).toStrictEqual([])

      s.type(pasteBox, sampleSarif).click(show).resolve(HtmlCommand.Focus, focused).type(nameBox, "suzuki")
      expect(s.subscriptions).toStrictEqual([])

      s.type(replyBox, " ")
      expect(s.subscriptions).toStrictEqual([])

      s.type(replyBox, "直す。")
      expect(s.subscriptions).toStrictEqual([LEAVE_GUARD])

      s.click(button("返信")).resolve(
        StampReply,
        ViewerMessage.Stamped({ id: "00000108-0000-4000-8000-000000000000", guid, action: "comment", time })
      )
      expect(s.subscriptions).toStrictEqual([LEAVE_GUARD])

      s.click(button("表をコピー")).resolve(CopyText, ViewerMessage.Copied({ target: CopyTarget.Table() }))
      expect(s.subscriptions).toStrictEqual([LEAVE_GUARD])

      s.click(button("レビュー結果をコピー"))
        .resolve(CopyText, ViewerMessage.Copied({ target: CopyTarget.Result() }))
        .resolve(ExpireCopyNotice, ViewerMessage.ExpiredCopyNotice())
      expect(s.subscriptions).toStrictEqual([])
    })
  )

  it.effect("コピーしていない返信がある時は、別のレビュー結果を貼り付ける前に確かめ、続けるか消すかを選べる", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.type(pasteBox, sampleSarif)
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .type(nameBox, "suzuki")
        .click(button("完了としてクローズ"))
        .resolve(StampReply, ViewerMessage.Stamped({ id: "00000109-0000-4000-8000-000000000000", guid, action: "complete", time }))
        .click(button("別のレビュー結果を貼り付ける"))
        .resolve(HtmlCommand.Focus, focused)
        .expect(question)
        .toHaveAttribute("role", "alert")
        .expect(notSaved)
        .toBeAbsent()
        .click(button("このまま続ける"))
        .resolve(HtmlCommand.Focus, focused)
        .expect(question)
        .toBeAbsent()
        .expect(notSaved)
        .toExist()
        .expect(button("再オープン"))
        .toExist()
        .click(button("別のレビュー結果を貼り付ける"))
        .resolve(HtmlCommand.Focus, focused)
        .click(button("消して貼り付ける"))
        .resolve(HtmlCommand.Focus, focused)
        .expect(pasteBox)
        .toHaveValue("")
    })
  )

  it.effect("書きかけの返信がある時も、別のレビュー結果を貼り付ける前に確かめる", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.type(pasteBox, sampleSarif)
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .type(replyBox, "書きかけ")
        .click(button("別のレビュー結果を貼り付ける"))
        .resolve(HtmlCommand.Focus, focused)
        .expect(question)
        .toExist()
        .expect(pasteBox)
        .toBeAbsent()
    })
  )
})
