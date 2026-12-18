import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Schema } from "effect"
import type { Locator } from "@playwright/test"
import { expect, test } from "./fixtures.ts"
import type { Workbench } from "./pages/workbench.ts"
import type { Editor } from "./vscode.ts"
import { reviewedWorkspace } from "./review-runs.ts"

const WATCHER_SETTLE_MS = 1000

const MESSAGE = "tmp2は役割が読み取れない。"

const run = await reviewedWorkspace({
  files: {
    "review-criteria/naming.md": "---\nshortDescription: 命名規則\nfullDescription: 変数名が役割を表すかを見る。\n---\n# 命名規則\n",
    "src/main.c": "int main() {\n  int tmp2 = 0;\n  return tmp2;\n}\n"
  },
  begin: ["--criteria", "review-criteria", "src"],
  findings: { naming: [{ file: "src/main.c", startLine: 2, startColumn: 7, endColumn: 11, message: MESSAGE }] }
})

const Sarif = Schema.fromJsonString(
  Schema.Struct({
    runs: Schema.Tuple([
      Schema.Struct({
        results: Schema.Tuple([
          Schema.Struct({
            suppressions: Schema.Array(Schema.Struct({ justification: Schema.String })),
            properties: Schema.optional(
              Schema.Struct({
                reviewRun: Schema.Struct({ replies: Schema.Array(Schema.Struct({ state: Schema.optional(Schema.String) })) })
              })
            )
          })
        ])
      })
    ])
  })
)

interface ElectronClipboard {
  readonly clipboard: { readonly readText: () => string; readonly writeText: (text: string) => void }
}

const writeClipboard = async (editor: Editor, text: string): Promise<void> => {
  await editor.app.evaluate(({ clipboard }: ElectronClipboard, written: string) => {
    clipboard.writeText(written)
  }, text)
}

const resultFile = async (workspace: string): Promise<string> => {
  const history = join(workspace, ".review-history")
  const name = (await readdir(history)).find((file) => file.endsWith(".reviewdesk.sarif")) ?? ""

  return join(history, name)
}

const savedResult = async (workspace: string) => {
  const [saved] = Schema.decodeSync(Sarif)(await readFile(await resultFile(workspace), "utf8")).runs[0].results

  return { reasons: saved.suppressions.map((suppression) => suppression.justification), replies: saved.properties?.reviewRun.replies ?? [] }
}

const withReply = (text: string, reply: string): string =>
  text.replace(
    '"suppressions": []',
    `"suppressions": [], "properties": { "reviewRun": { "replies": [{ "id": "4b3c2d1e-0f9a-4b8c-9d7e-6f5a4b3c2d1e", "timeUtc": "2026-12-12T01:00:00.000Z", "author": { "name": "suzuki", "kind": "person" }, "message": { "text": "${reply}" } }] } }`
  )

test.use({ files: run, settings: { "comments.collapseOnResolve": false } })

test("返信欄に理由を書いて「Close as Not Planned」を押すと、結果ファイルに理由が残り、スレッドが予定なしとしてクローズされる", async ({
  workbench,
  workspace
}) => {
  const { view, thread } = await workbench.openSingleFinding(/^main\.c/u, MESSAGE)

  await workbench.reply(thread, "テスト用のコードなので対象外。")
  await thread.getByRole("button", { name: "Close as Not Planned" }).click()

  await expect(workbench.commentThread(MESSAGE).getByText("テスト用のコードなので対象外。")).toBeVisible()
  await expect(workbench.commentThread(MESSAGE).getByText("Closed as not planned", { exact: true })).toBeVisible()
  await expect(workbench.commentThread(MESSAGE).getByRole("button", { name: "Reopen" })).toBeVisible()
  await expect(workbench.commentThread(MESSAGE).getByRole("button", { name: "Close as Not Planned" })).toHaveCount(0)
  await expect(workbench.treeItem(view, /0 need action · src · 1 finding in 1 file/u)).toBeVisible()
  expect(await savedResult(workspace)).toStrictEqual({ reasons: ["テスト用のコードなので対象外。"], replies: [{ state: "not_planned" }] })
})

test("返信欄が空の間は「Reply」と「Close as Not Planned」を押せず、空白だけの理由では理由を求め、結果ファイルを変えない", async ({
  workbench,
  workspace
}) => {
  const { thread } = await workbench.openSingleFinding(/^main\.c/u, MESSAGE)
  const before = await readFile(await resultFile(workspace), "utf8")
  const close = thread.getByRole("button", { name: "Close as Not Planned" })

  await workbench.reply(thread, "")
  await expect(close).toBeDisabled()
  await expect(thread.getByRole("button", { name: /^Reply \(/u })).toBeDisabled()
  await expect(thread.getByRole("button", { name: "Close as Completed" })).toBeEnabled()

  await workbench.type(" ")
  await close.click()

  await expect(workbench.notification(/Write the reason for closing as not planned in the reply box/u)).toBeVisible()
  expect(await readFile(await resultFile(workspace), "utf8")).toBe(before)
})

test("書きかけの返信があるうちに他の人の返信が結果ファイルに入っても、スレッドは1つのままで、書きかけの返信が消えない", async ({
  workbench,
  workspace
}) => {
  const { thread } = await workbench.openSingleFinding(/^main\.c/u, MESSAGE)
  const file = await resultFile(workspace)

  await workbench.reply(thread, "書きかけの返信")
  await writeFile(file, withReply(await readFile(file, "utf8"), "別の人の返信。"))

  await expect(workbench.commentThread(MESSAGE).getByText("別の人の返信。")).toBeVisible()
  await expect(workbench.commentThread(MESSAGE).getByText("書きかけの返信")).toBeVisible()
  await expect(workbench.commentThreads).toHaveCount(1)
})

const expectState = async (workbench: Workbench, view: Locator, open: RegExp, change: string) => {
  await expect(workbench.treeItem(view, open)).toBeVisible()
  await expect(workbench.commentThread(MESSAGE).getByText(change, { exact: true })).toBeVisible()
}

const closeAsCompleted = async (workbench: Workbench, text: string) => {
  const { view, thread } = await workbench.openSingleFinding(/^main\.c/u, MESSAGE)

  await workbench.reply(thread, text)
  await thread.getByRole("button", { name: "Close as Completed" }).click()
  await expectState(workbench, view, /0 need action ·/u, "Closed as completed")

  return view
}

test("返信欄を空のまま「Close as Completed」を押すとクローズし、見出しの「Reopen」で再オープンできる", async ({ workbench, workspace }) => {
  const view = await closeAsCompleted(workbench, "")

  await workbench.commentThread(MESSAGE).getByRole("button", { name: "Reopen" }).dispatchEvent("click")
  await expectState(workbench, view, /1 needs action ·/u, "Reopened")

  expect((await savedResult(workspace)).replies).toStrictEqual([{ state: "completed" }, { state: "open" }])
})

test("返信欄に書いて「Close as Completed」を押すと、その文がクローズのコメントとして残る", async ({ workbench, workspace }) => {
  await closeAsCompleted(workbench, "名前をcountに直した。")

  await expect(workbench.commentThread(MESSAGE).getByText("名前をcountに直した。")).toBeVisible()
  expect(await savedResult(workspace)).toStrictEqual({ reasons: [], replies: [{ state: "completed" }] })
  expect(await readFile(await resultFile(workspace), "utf8")).toContain("名前をcountに直した。")
})

test("実行の右クリックで結果をクリップボードにコピーし、書き足した結果を取り込める", async ({ editor, workbench, workspace }) => {
  const { view } = await workbench.openSingleFinding(/^main\.c/u, MESSAGE)
  const runItem = workbench.treeItem(view, /1 finding in 1 file/u)

  await workbench.contextMenu(runItem, "Copy Review Result")
  await expect(workbench.notification(/Copied the review result/u)).toBeVisible()

  const copied = await editor.app.evaluate(({ clipboard }: ElectronClipboard) => clipboard.readText())
  expect(copied).toBe(await readFile(await resultFile(workspace), "utf8"))

  const answered = copied.replace(
    '"suppressions": []',
    '"suppressions": [{ "kind": "external", "status": "accepted", "justification": "対象外。" }], "properties": { "reviewRun": { "replies": [{ "id": "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918", "timeUtc": "2026-12-14T01:02:03Z", "author": { "name": "tanaka", "kind": "person" }, "message": { "text": "対象外。" }, "state": "not_planned" }] } }'
  )

  await writeClipboard(editor, answered)
  await workbench.contextMenu(runItem, "Import Replies from Clipboard")

  await expect(workbench.notification(/Imported 1 reply\. 0 findings still need action\./u)).toBeVisible()
  await expect(workbench.treeItem(view, /0 need action ·/u)).toBeVisible()
  expect(await savedResult(workspace)).toStrictEqual({ reasons: ["対象外。"], replies: [{ state: "not_planned" }] })
})

test("返信を書いてすぐに別の結果ファイルの返信を取り込むと、どちらの返信も結果ファイルに残る", async ({ editor, workbench, workspace }) => {
  const { view, thread } = await workbench.openSingleFinding(/^main\.c/u, MESSAGE)
  const runItem = workbench.treeItem(view, /1 finding in 1 file/u)
  const answered = withReply(await readFile(await resultFile(workspace), "utf8"), "取り込む返信。")

  await writeClipboard(editor, answered)
  await workbench.reply(thread, "名前を直した。")
  await thread.getByRole("button", { name: "Close as Completed" }).click()
  await workbench.contextMenu(runItem, "Import Replies from Clipboard")

  await expect(workbench.notification(/Imported 1 reply\. 0 findings still need action\./u)).toBeVisible()
  await expect(workbench.commentThread(MESSAGE).getByText("取り込む返信。")).toBeVisible()
  await expect(workbench.commentThread(MESSAGE).getByText("名前を直した。")).toBeVisible()
  expect(await savedResult(workspace)).toStrictEqual({ reasons: [], replies: [{}, { state: "completed" }] })
})

const replyAndExpectNothingRemoved = async (workbench: Workbench, thread: Locator, tab: Locator): Promise<void> => {
  const removed = await workbench.recordRemovedTabsAndExplorerRows()

  await workbench.reply(thread, "直した。")
  await thread.getByRole("button", { name: "Close as Completed" }).click()

  await expect(workbench.commentThread(MESSAGE).getByText("Closed as completed", { exact: true })).toBeVisible()
  await expect(tab).toBeVisible()
  await delay(WATCHER_SETTLE_MS)
  expect(await removed()).toStrictEqual([])
}

test.describe("結果ファイルを開いたまま返信する", () => {
  test.use({ settings: { "comments.collapseOnResolve": false, "workbench.editor.enablePreview": false } })

  test("返信しても、結果ファイルの概要のタブとエクスプローラーの行が一度も消えない", async ({ workbench }) => {
    const view = await workbench.openHistory()
    const runItem = workbench.treeItem(view, /1 needs action · src · 1 finding in 1 file/u)
    await workbench.openRunOverview(view, /1 needs action · src · 1 finding in 1 file/u)
    await workbench.openRunFile(view, /1 needs action · src · 1 finding in 1 file/u, /^main\.c/u)
    const thread = workbench.commentThread(MESSAGE)
    await expect(thread).toBeVisible()
    await runItem.hover()
    await runItem.getByRole("button", { name: "Reveal in Explorer" }).click()
    const explorerRow = workbench.explorerRow(/\.reviewdesk\.sarif$/u)
    await expect(explorerRow).toBeVisible()

    await replyAndExpectNothingRemoved(workbench, thread, workbench.editorTab(/\.reviewdesk\.sarif/u))
    await expect(explorerRow).toBeVisible()
  })

  test("結果ファイルをテキストエディタで開いたまま返信しても、タブが一度も消えない", async ({ workbench }) => {
    const view = await workbench.openHistory()
    const overview = await workbench.openRunOverview(view, /1 needs action · src · 1 finding in 1 file/u)
    await expect(overview.getByText("src/main.c")).toBeVisible()
    const tab = workbench.editorTab(/\.reviewdesk\.sarif/u)
    await workbench.reopenActiveEditorWith("Text Editor")
    await expect(workbench.activeEditorText).toContainText('"version": "2.1.0"')

    await workbench.openRunFile(view, /1 needs action · src · 1 finding in 1 file/u, /^main\.c/u)
    const thread = workbench.commentThread(MESSAGE)
    await expect(thread).toBeVisible()

    await replyAndExpectNothingRemoved(workbench, thread, tab)
    await tab.click()
    await expect(workbench.activeEditorText).toContainText('"version": "2.1.0"')
  })
})
