import { describe, expect, it } from "@effect/vitest"
import { Effect, Result } from "effect"
import { HtmlCommand } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { addReply } from "../../../core/replies.ts"
import {
  ALLOWED_CASES,
  labeled,
  REFUSED_CASES,
  RESPONSE_AUTHORS,
  RESPONSE_TEXT,
  sarifInState,
  type ResponseCase
} from "../../test/response-matrix.ts"
import { findingGuid, sampleSarif } from "../../test/runs.ts"
import { button, focused, nameBox, nth, pasteBox, replyBox, show, text } from "./locators.ts"
import { Viewer } from "./viewer.ts"
import { CopyTarget, CopyText, ExpireCopyNotice, StampReply, ViewerMessage } from "./viewer-model.ts"

const guid = findingGuid(0)
const time = "2026-12-13T01:00:00.000Z"

const replyId = "00000105-0000-4000-8000-000000000000"
const needName = text("返信するには名前を入力してください。 名前を入力")
const needReason = text("「予定なしとしてクローズ」する場合は理由を入力してください。")
const notSaved = text("返信はこのページの中だけにあります。レビュー結果をコピーして持ち帰ってください。")

describe("Viewerで指摘に対応する", () => {
  it.effect("名前を入力するまでは返信も状態の変更もできず、予定なしとしてクローズする時は理由を書くまで押せない", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.type(pasteBox, sampleSarif)
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .expect(needName)
        .toExist()
        .expect(replyBox)
        .toHaveAttribute("aria-describedby", `hint-${guid}`)
        .expect(button("完了としてクローズ"))
        .toBeDisabled()
        .type(nameBox, "suzuki")
        .expect(needName)
        .toBeAbsent()
        .expect(needReason)
        .toHaveAttribute("id", `hint-${guid}`)
        .expect(button("完了としてクローズ"))
        .toBeDisabled(false)
        .expect(button("予定なしとしてクローズ"))
        .toBeDisabled()
        .expect(button("返信"))
        .toBeDisabled()
        .type(replyBox, "仕様どおり。")
        .expect(button("予定なしとしてクローズ"))
        .toBeDisabled(false)
    })
  )

  it.effect("名前が無い時の案内の「名前を入力」で、名前の欄に移る", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.type(pasteBox, sampleSarif)
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .click(button("名前を入力"))
        .expectExact(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, focused)

      expect(s.pending).toStrictEqual([])
    })
  )
})

describe("Viewerで指摘の状態を変える", () => {
  it.effect("予定なしとしてクローズすると、理由が返信として残り、要対応の指摘が減り、コピーするレビュー結果に入る", () =>
    Effect.gen(function* () {
      const reply = {
        id: replyId,
        time,
        author: { name: "suzuki", kind: "person" as const },
        action: "dismiss" as const,
        text: "仕様どおり。"
      }

      const updated = Result.getOrThrow(addReply(sampleSarif, guid, reply)).text
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.type(pasteBox, sampleSarif)
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .expect(text("要対応の指摘1件"))
        .toExist()
        .expect(button("main.c 1 対応済み"))
        .toBeAbsent()
        .type(nameBox, " suzuki ")
        .type(replyBox, " 仕様どおり。 ")
        .click(button("予定なしとしてクローズ"))
        .expectExact(StampReply.make({ guid, action: "dismiss" }))
        .resolve(StampReply, ViewerMessage.Stamped({ id: replyId, guid, action: "dismiss", time }))
        .expect(text("要対応の指摘0件"))
        .toExist()
        .expect(button("main.c 1 対応済み"))
        .toExist()
        .expect(text("仕様どおり。"))
        .toExist()
        .expect(text("suzuki · 2026-12-13 10:00 · 予定なしとしてクローズした"))
        .toExist()
        .expect(nth(HtmlLocator.role("time"), 1))
        .toHaveAttribute("datetime", time)
        .expect(replyBox)
        .toHaveValue("")
        .expect(replyBox)
        .toHaveAttribute("aria-describedby", false)
        .expect(needReason)
        .toBeAbsent()
        .expect(button("再オープン"))
        .toExist()
        .expect(notSaved)
        .toExist()
        .click(button("レビュー結果をコピー"))
        .expectExact(CopyText.make({ text: updated, target: CopyTarget.Result() }))
        .resolve(CopyText, ViewerMessage.Copied({ target: CopyTarget.Result() }))
        .expect(notSaved)
        .toBeAbsent()
        .resolve(ExpireCopyNotice, ViewerMessage.ExpiredCopyNotice())
    })
  )

  it.effect("完了としてクローズした指摘は、再オープンできる", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.type(pasteBox, sampleSarif)
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .type(nameBox, "suzuki")
        .click(button("完了としてクローズ"))
        .resolve(StampReply, ViewerMessage.Stamped({ id: "00000106-0000-4000-8000-000000000000", guid, action: "complete", time }))
        .expect(button("完了としてクローズ"))
        .toBeAbsent()
        .expect(HtmlLocator.role("link", { name: "42行目 警告 クローズ(完了)" }))
        .toExist()
        .click(button("再オープン"))
        .resolve(
          StampReply,
          ViewerMessage.Stamped({ id: "00000107-0000-4000-8000-000000000000", guid, action: "reopen", time: "2026-12-13T02:00:00.000Z" })
        )
        .expect(button("完了としてクローズ"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "42行目 警告" }))
        .toExist()
        .expect(text("要対応の指摘1件"))
        .toExist()
    })
  )
})

const ACTION_LABELS = { comment: "返信", complete: "完了としてクローズ", reopen: "再オープン", dismiss: "予定なしとしてクローズ" } as const

const personCases = <C extends ResponseCase>(cases: ReadonlyArray<C>): ReadonlyArray<C> =>
  cases.filter((responseCase) => responseCase.kind === "person")

const drafted = (state: ResponseCase["state"]) =>
  Effect.map(HtmlScene.make(Viewer, { language: "ja" }), (s) =>
    s
      .type(pasteBox, sarifInState(state))
      .click(show)
      .resolve(HtmlCommand.Focus, focused)
      .type(nameBox, RESPONSE_AUTHORS.person.name)
      .type(replyBox, RESPONSE_TEXT)
  )

describe("Viewerの対応のボタンと許可の表", () => {
  it.effect.each(labeled(personCases(ALLOWED_CASES)))("%sのボタンを出し、押せるようにする", ([, { state, action }]) =>
    Effect.map(drafted(state), (s) => {
      s.expect(button(ACTION_LABELS[action])).toBeDisabled(false)
    })
  )

  it.effect.each(labeled(personCases(REFUSED_CASES)))("%sのボタンは出さない", ([, { state, action }]) =>
    Effect.map(drafted(state), (s) => {
      s.expect(button(ACTION_LABELS[action])).toBeAbsent()
    })
  )
})
