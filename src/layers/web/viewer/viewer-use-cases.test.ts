import { describe, expect, it } from "vitest"
import { RESPONSE_ACTION_KINDS } from "../../../core/finding-response.ts"
import { USE_CASES, type UseCaseId } from "../../../core/use-cases.ts"
import { CopyTarget, ViewerMessage } from "./viewer-model.ts"
import { viewerUseCase } from "./viewer-use-cases.ts"

const TARGETS = [CopyTarget.Result(), CopyTarget.Table(), CopyTarget.Fix({ guid: "g" })]

const MESSAGES: Readonly<Record<keyof typeof ViewerMessage.cases, ReadonlyArray<typeof ViewerMessage.Type>>> = {
  UpdatedPaste: [ViewerMessage.UpdatedPaste({ text: "" })],
  SubmittedPaste: [ViewerMessage.SubmittedPaste()],
  ClickedReadClipboard: [ViewerMessage.ClickedReadClipboard()],
  ReadClipboard: [ViewerMessage.ReadClipboard({ text: "" })],
  FailedReadClipboard: [ViewerMessage.FailedReadClipboard()],
  SelectedFile: [ViewerMessage.SelectedFile({ index: 0 })],
  UpdatedAuthor: [ViewerMessage.UpdatedAuthor({ name: "" })],
  ClickedEnterAuthor: [ViewerMessage.ClickedEnterAuthor()],
  UpdatedReply: [ViewerMessage.UpdatedReply({ guid: "g", text: "" })],
  ClickedRespond: RESPONSE_ACTION_KINDS.map((action) => ViewerMessage.ClickedRespond({ guid: "g", action })),
  Stamped: RESPONSE_ACTION_KINDS.map((action) =>
    ViewerMessage.Stamped({ id: "0000010a-0000-4000-8000-000000000000", guid: "g", action, time: "" })
  ),
  ClickedCopy: TARGETS.map((target) => ViewerMessage.ClickedCopy({ target })),
  Copied: TARGETS.map((target) => ViewerMessage.Copied({ target })),
  FailedCopy: TARGETS.map((target) => ViewerMessage.FailedCopy({ target })),
  ExpiredCopyNotice: [ViewerMessage.ExpiredCopyNotice()],
  ClickedOpenAnother: [ViewerMessage.ClickedOpenAnother()],
  ClickedDiscard: [ViewerMessage.ClickedDiscard()],
  ClickedKeep: [ViewerMessage.ClickedKeep()]
}

const forWeb = Object.entries(USE_CASES).flatMap(([id, { surfaces }]) => (surfaces.some((surface) => surface === "web") ? [id] : []))

describe("HTMLのビューアのユースケース", () => {
  it("確かめるメッセージは、ビューアの受け取るメッセージを全て含む", () => {
    expect(Object.keys(MESSAGES).toSorted()).toStrictEqual(Object.keys(ViewerMessage.cases).toSorted())
  })

  it("ビューアの操作が実装するユースケースは、HTMLのビューアを使うと決めたユースケースと過不足なく同じ", () => {
    const implemented = new Set<UseCaseId>(Object.values(MESSAGES).flatMap((messages) => messages.map((message) => viewerUseCase(message))))

    expect([...implemented].toSorted()).toStrictEqual(forWeb.toSorted())
  })

  it("コピーする物ごとに、結果の共有、表の書き出し、修正案の適用のユースケースにする", () => {
    expect(TARGETS.map((target) => viewerUseCase(ViewerMessage.ClickedCopy({ target })))).toStrictEqual([
      "run.share",
      "findings.export-table",
      "fix.apply"
    ])
  })
})
