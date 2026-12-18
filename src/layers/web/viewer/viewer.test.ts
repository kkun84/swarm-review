import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlCommand } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { sampleSarif } from "../../test/runs.ts"
import { focused, pasteBox, show } from "./locators.ts"
import { Viewer } from "./viewer.ts"
import { ReadClipboard, ViewerMessage } from "./viewer-model.ts"

const readClipboard = HtmlLocator.role("button", { name: "クリップボードから読み込んで表示" })

describe("Viewerで結果を読み込む", () => {
  it.effect("貼り付けたレビュー結果の題と最初のファイルの指摘を見せ、別のレビュー結果を貼り付ける画面に戻れる", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.type(pasteBox, sampleSarif)
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .expect(HtmlLocator.role("heading", { name: "src" }))
        .toExist()
        .expect(HtmlLocator.role("heading", { name: "src/app/main.c" }))
        .toExist()
        .expect(Locator.text("変数名tmp2は役割が読み取れない。"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "42行目 警告" }))
        .toExist()
        .click(HtmlLocator.role("button", { name: "別のレビュー結果を貼り付ける" }))
        .resolve(HtmlCommand.Focus, focused)
        .expect(pasteBox)
        .toHaveValue("")
    })
  )

  it.effect("Reviewdeskの結果でない貼り付けは、貼り付けた欄に理由を結び付けて出し、貼り付けた中身を残す", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.expect(pasteBox)
        .toHaveAttribute("aria-invalid", false)
        .type(pasteBox, "{}")
        .click(show)
        .resolve(HtmlCommand.Focus, focused)
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/^Reviewdeskの結果として読めません: /u)
        .expect(HtmlLocator.role("alert"))
        .toHaveAttribute("id", "paste-invalid")
        .expect(pasteBox)
        .toHaveValue("{}")
        .expect(pasteBox)
        .toHaveAttributes({ "aria-invalid": "true", "aria-describedby": "paste-invalid paste-intro" })
    })
  )
})

describe("Viewerでクリップボードから読み込む", () => {
  it.effect("クリップボードから読んで表示でき、読めなかった時は欄に貼り付けるよう案内する", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.click(readClipboard)
        .expectExact(ReadClipboard.make())
        .resolve(ReadClipboard, ViewerMessage.FailedReadClipboard())
        .expect(HtmlLocator.role("alert"))
        .toHaveText("クリップボードを読み込めませんでした。下の欄に貼り付けてください。")
        .type(pasteBox, "{")
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
        .click(readClipboard)
        .resolve(ReadClipboard, ViewerMessage.ReadClipboard({ text: sampleSarif }))
        .resolve(HtmlCommand.Focus, focused)
        .expect(HtmlLocator.role("heading", { name: "src/app/main.c" }))
        .toExist()
    })
  )

  it.effect("クリップボードの中身がReviewdeskの結果でなければ、読んだ中身を欄に残して理由を出す", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, { language: "ja" })

      s.click(readClipboard)
        .resolve(ReadClipboard, ViewerMessage.ReadClipboard({ text: "メモ" }))
        .resolve(HtmlCommand.Focus, focused)
        .expect(pasteBox)
        .toHaveValue("メモ")
        .expect(HtmlLocator.role("alert"))
        .toExist()
    })
  )
})
