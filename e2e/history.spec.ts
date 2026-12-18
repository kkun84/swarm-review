import { access, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import type { FrameLocator } from "@playwright/test"
import { expect, test } from "./fixtures.ts"
import type { Workbench } from "./pages/workbench.ts"
import { reviewedWorkspace } from "./review-runs.ts"
import { writeFiles } from "./vscode.ts"

const criteria = {
  "review-criteria/naming.md":
    "---\nshortDescription: 命名規則\nfullDescription: 変数名が役割を表すかを見る。\n---\n# 命名規則\n変数名は役割を表す。\n",
  "review-criteria/security/input.md":
    "---\nshortDescription: 入力検証\nfullDescription: 外からの入力を確かめているかを見る。\n---\n# 入力検証\n"
}

const folderRun = await reviewedWorkspace({
  files: { ...criteria, "src/app/main.c": "int main() {\n  int tmp2 = 0;\n  return tmp2;\n}\n", "src/app/clean.c": "int ok;\n" },
  begin: ["--criteria", "review-criteria", "src"],
  findings: {
    naming: [{ file: "src/app/main.c", startLine: 2, startColumn: 7, endColumn: 11, message: "tmp2は役割が読み取れない。" }],
    "security/input": []
  }
})

const diffRun = await reviewedWorkspace({
  files: { ...criteria, "v2/mod.c": "int renamed;\n", "v2/new.c": "int fresh;\n" },
  begin: ["--criteria", "review-criteria", "--diff"],
  diff: {
    before: { "mod.c": "int old;\n" },
    changes: {
      before: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d", label: "main" },
      after: { workingTree: "v2" },
      changes: [
        { status: "modified", before: "mod.c", after: "mod.c" },
        { status: "added", after: "new.c" }
      ]
    },
    patch: "--- mod.c\n+++ mod.c\n@@ -1 +1 @@\n-int old;\n+int renamed;\n--- /dev/null\n+++ new.c\n@@ -0,0 +1 @@\n+int fresh;\n"
  },
  findings: {
    naming: [{ file: "mod.c", startLine: 1, message: "renamedの意味が広い。" }],
    "security/input": []
  }
})

const expectRows = async (preview: FrameLocator, names: ReadonlyArray<RegExp>): Promise<void> => {
  for (const name of names) {
    await expect(preview.getByRole("row", { name })).toBeVisible()
  }
}

const expectReviewedCode = async (workbench: Workbench, tab: RegExp, code: string, comment: string): Promise<void> => {
  await expect(workbench.editorTab(tab)).toBeVisible()
  await expect(workbench.activeEditorText).toContainText(code)
  await expect(workbench.commentThread(comment)).toBeVisible()
}

const expectReadOnly = async (workbench: Workbench): Promise<void> => {
  await workbench.activeEditorText.click()
  await workbench.type("EDITED")
  await expect(workbench.activeEditorText).not.toContainText("EDITED")
}

test.describe("フォルダのレビュー", () => {
  test.use({ files: folderRun })

  test("履歴からファイルを開くと、レビュー時点のコードが読み取り専用で開き、指摘がコメントで出る", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await workbench.openRunFile(view, /1 needs action · src · 1 finding in 1 file/u, /^main\.c/u)

    await expectReviewedCode(workbench, /^main\.c \(review \d{4}-\d{2}-\d{2} \d{2}:\d{2}\)/u, "int tmp2 = 0;", "tmp2は役割が読み取れない。")
    await expect(workbench.commentThread("tmp2は役割が読み取れない。").getByText("命名規則", { exact: true })).toHaveCount(1)
    await expect(workbench.commentThread("tmp2は役割が読み取れない。").getByText("reviewdesk", { exact: true })).toBeVisible()
    await expect(workbench.commentThread("tmp2は役割が読み取れない。").locator(".timestamp")).toHaveText(/\S/u)
    const panelItem = await workbench.commentsPanelItem("tmp2は役割が読み取れない。")
    await expect(panelItem).toBeVisible()
    await expect(panelItem.locator(".comment-metadata .timestamp")).toHaveText(/\S/u)
    await expect(view.getByText("tmp2は役割が読み取れない。")).toHaveCount(0)

    await expectReadOnly(workbench)
  })

  test("実行の行をクリックすると、概要が読み取り専用のプレビューで開き、行は開かない。概要には指摘の無いファイルも出る", async ({
    workbench
  }) => {
    const view = await workbench.openHistory()
    const run = /1 needs action · src · 1 finding in 1 file/u
    const preview = await workbench.openRunOverview(view, run)

    await expect(preview.getByRole("heading", { level: 1, name: "src" })).toBeVisible()
    await expect(preview.getByText("Finished", { exact: true }).first()).toBeVisible()
    await expect(preview.getByRole("listitem").filter({ hasText: /^src\/$/u })).toBeVisible()
    await expect(preview.getByRole("heading", { level: 2, name: "Reviewed files" })).toBeVisible()
    await expect(preview.getByText("2 files (1 with findings, 1 without findings)")).toBeVisible()
    await expectRows(preview, [
      /src\/app\/clean\.c ✓ No findings/u,
      /src\/app\/main\.c 1/u,
      /命名規則 naming 1 Finished/u,
      /入力検証 security\/input 0 Finished/u
    ])
    await expect(preview.getByRole("link", { name: "src/app/clean.c" })).toHaveCount(0)
    await expect(preview.getByText("1 needs action", { exact: true })).toBeVisible()
    await expect(preview.getByText("1 finding in 1 file (0 errors, 1 warning, 0 notes)", { exact: true })).toBeVisible()
    await expect(preview.getByRole("term").filter({ hasText: "Result file" })).toBeVisible()
    await expect(workbench.treeItem(view, run)).toHaveAttribute("aria-expanded", "false")
  })

  test("概要のファイルのリンクをクリックすると、レビュー時点のコードが指摘のコメント付きで開く", async ({ workbench }) => {
    await workbench.openOverviewLink(/1 needs action · src · 1 finding in 1 file/u, "src/app/main.c")

    await expectReviewedCode(workbench, /^main\.c/u, "int tmp2 = 0;", "tmp2は役割が読み取れない。")
  })

  test("指摘の無いファイルは、ツリーに出ず、フォルダだけの階層は1行にまとまる", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await workbench.expand(workbench.treeItem(view, /· src ·/u))
    await expect(workbench.treeItem(view, /^main\.c/u)).toBeVisible()
    await expect(workbench.treeItem(view, /^clean\.c/u)).toHaveCount(0)
    await expect(workbench.treeItem(view, /^src\/app/u)).toBeVisible()
  })

  test("実行の行のボタンの操作は、右クリックのメニューからもできる", async ({ workbench }) => {
    const view = await workbench.openHistory()
    const menu = await workbench.openContextMenu(workbench.treeItem(view, /· src ·/u))

    for (const name of ["Reveal in Explorer", "Copy Review Result", "Import Replies from Clipboard", "Delete Review"]) {
      await expect(menu.getByRole("menuitem", { name })).toBeVisible()
    }
  })
})

test.describe("フォルダのレビューの観点ファイル", () => {
  test.use({ files: folderRun })

  test("概要の観点のリンクをクリックすると、レビュー時点の観点ファイルが読み取り専用で開く", async ({ workbench }) => {
    await workbench.openOverviewLink(/1 needs action · src · 1 finding in 1 file/u, "命名規則")

    await expect(workbench.editorTab(/^naming\.md/u)).toBeVisible()
    await expect(workbench.activeEditorText).toContainText('fullDescription: "変数名が役割を表すかを見る。"')
    await expect(workbench.activeEditorText).toContainText("変数名は役割を表す。")
    await expect(workbench.commentThreads).toHaveCount(0)

    await expectReadOnly(workbench)
  })

  test("指摘のコメントの見出しの「Open Criterion」で、指摘した観点のレビュー時点の観点ファイルをコードの横に開く", async ({
    workbench
  }) => {
    const view = await workbench.openHistory()
    await workbench.openRunFile(view, /1 needs action · src · 1 finding in 1 file/u, /^main\.c/u)
    await workbench.commentThread("tmp2は役割が読み取れない。").getByRole("button", { name: "Open Criterion" }).click()

    await expect(workbench.editorTab(/^naming\.md/u)).toBeVisible()
    await expect(workbench.activeEditorText).toContainText("変数名は役割を表す。")
    await expect(workbench.editorTab(/^main\.c/u)).toBeVisible()
    await expect(workbench.commentThread("tmp2は役割が読み取れない。")).toBeVisible()
  })

  test("観点ファイルのエディタの右上の「Open Current File」で、ワークスペースの今の観点ファイルを開く", async ({ workbench }) => {
    await workbench.openOverviewLink(/1 needs action · src · 1 finding in 1 file/u, "命名規則")
    await expect(workbench.activeEditorText).toContainText('shortDescription: "命名規則"')
    await workbench.editorAction("Open Current File").click()

    await expect(workbench.activeEditorText).toContainText("shortDescription: 命名規則")
    await expect(workbench.activeEditorText).not.toContainText('"命名規則"')
    await workbench.type("EDITED")
    await expect(workbench.activeEditorText).toContainText("EDITED")
  })
})

test.describe("エディタからレビューの概要を開く", () => {
  test.use({ files: folderRun })

  test("レビュー時点のコードと観点ファイルのエディタの右上の「Open Review Overview」で、そのレビューの概要を開く", async ({
    workbench
  }) => {
    await workbench.openWorkspaceFile("src/app/main.c")
    await expect(workbench.editorTab(/^main\.c/u)).toBeVisible()
    await expect(workbench.editorAction("Open Review Overview")).toHaveCount(0)

    const view = await workbench.openHistory()
    await workbench.openRunFile(view, /1 needs action · src · 1 finding in 1 file/u, /^main\.c/u)
    await workbench.editorAction("Open Review Overview").click()

    await expect(workbench.editorTab(/\.reviewdesk\.sarif/u)).toBeVisible()
    await expect(workbench.overviewFrame.getByRole("heading", { level: 1, name: "src" })).toBeVisible()

    await workbench.overviewFrame.getByRole("link", { name: "命名規則" }).click()
    await expect(workbench.editorTab(/^naming\.md/u)).toBeVisible()
    await workbench.editorAction("Open Review Overview").click()

    await expect(workbench.overviewFrame.getByRole("heading", { level: 1, name: "src" })).toBeVisible()
  })
})

test.describe("クローズした指摘", () => {
  const closed = Object.fromEntries(
    Object.entries(folderRun).map(([path, text]) => [
      path,
      path.endsWith(".sarif")
        ? text.replace(
            '"suppressions": []',
            '"suppressions": [], "properties": { "reviewRun": { "replies": [{ "id": "2a1f0c3e-5b6d-4e7f-8a9b-0c1d2e3f4a5b", "timeUtc": "2026-12-12T01:00:00.000Z", "author": { "name": "suzuki", "kind": "person" }, "message": { "text": "名前を直した。" }, "state": "completed" }] } }'
          )
        : text
    ])
  )

  test.use({ files: closed })

  test("クローズした指摘のスレッドは畳んで開き、実行の行は対応が要らないことを示す", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await workbench.openRunFile(view, /0 need action · src · 1 finding in 1 file/u, /^main\.c/u)

    await expect(workbench.activeEditorText).toContainText("int tmp2 = 0;")
    await expect(await workbench.commentsPanelItem("tmp2は役割が読み取れない。")).toBeVisible()
    await expect(workbench.commentThread("tmp2は役割が読み取れない。")).toBeHidden()
  })
})

test.describe("差分のレビュー", () => {
  test.use({ files: diffRun })

  test("概要に、比べた2つの状態と、変更した全てのファイルの変更の種類と指摘の件数が出る", async ({ workbench }) => {
    const view = await workbench.openHistory()
    const preview = await workbench.openRunOverview(view, /1 needs action · main → v2 · 1 finding in 1 file/u)

    await expect(preview.getByRole("heading", { level: 2, name: "Compared states" })).toBeVisible()
    await expectRows(preview, [/Revision a1b2c3d/u, /Working tree +v2\//u, /mod\.c Modified 1/u, /new\.c Added ✓ No findings/u])
  })

  test("概要のファイルのリンクをクリックすると、差分ビューになり、変更後の側に指摘が出る", async ({ workbench }) => {
    await workbench.openOverviewLink(/1 needs action · main → v2 · 1 finding in 1 file/u, "mod.c")

    await expect(workbench.diffEditor).toBeVisible()
    await expect(workbench.commentThread("renamedの意味が広い。")).toBeVisible()
  })

  test("ファイルを開くと差分ビューになり、変更後の側に指摘が出る。右上のボタンで、そのレビューの概要と作業ツリーの今のファイルを開く", async ({
    workbench
  }) => {
    const view = await workbench.openHistory()
    await workbench.openRunFile(view, /1 needs action · main → v2 · 1 finding in 1 file/u, /^mod\.c/u)

    await expect(workbench.diffEditor).toBeVisible()
    await expect(workbench.commentThread("renamedの意味が広い。")).toBeVisible()

    await workbench.editorAction("Open Current File").click()
    await expect(workbench.diffEditor).toBeHidden()
    await expect(workbench.activeEditorText).toContainText("int renamed;")
    await workbench.type("EDITED")
    await expect(workbench.activeEditorText).toContainText("EDITED")

    await workbench.treeItem(view, /^mod\.c/u).click()
    await expect(workbench.diffEditor).toBeVisible()
    await workbench.editorAction("Open Review Overview").click()
    await expect(workbench.overviewFrame.getByRole("heading", { level: 2, name: "Compared states" })).toBeVisible()
  })
})

const sharedResult = Object.entries(folderRun).find(([path]) => path.endsWith(".reviewdesk.sarif"))?.[1] ?? ""

test.describe("結果ファイルを直接開く", () => {
  test.use({
    settings: { "comments.collapseOnResolve": false },
    files: {
      "src/app/main.c": "int main() {\n  int tmp2 = 0;\n  return tmp2;\n}\n",
      "shared/pr-42.reviewdesk.sarif": sharedResult,
      "other/eslint.sarif": '{\n  "version": "2.1.0",\n  "runs": []\n}\n'
    }
  })

  test("履歴フォルダの外にある.reviewdesk.sarifを開いてもJSONではなく概要が開き、リンクからコードと指摘を開いて返信できる", async ({
    workbench
  }) => {
    await workbench.openWorkspaceFile("shared/pr-42.reviewdesk.sarif")

    await expect(workbench.editorTab(/^pr-42\.reviewdesk\.sarif/u)).toBeVisible()
    const overview = workbench.overviewFrame
    await expect(overview.getByRole("heading", { level: 1, name: "src" })).toBeVisible()
    await expect(overview.getByText("shared/pr-42.reviewdesk.sarif")).toBeVisible()
    await expectRows(overview, [/src\/app\/main\.c 1/u])

    await overview.getByRole("link", { name: "src/app/main.c" }).click()
    await expectReviewedCode(workbench, /^main\.c/u, "int tmp2 = 0;", "tmp2は役割が読み取れない。")

    const thread = workbench.commentThread("tmp2は役割が読み取れない。")
    await workbench.reply(thread, "外部ファイルへの返信。")
    await thread.getByRole("button", { name: "Close as Completed" }).click()
    await expect(thread.getByText("外部ファイルへの返信。")).toBeVisible()
    await expect(thread.getByText("Closed as completed", { exact: true })).toBeVisible()
  })

  test("通常の.sarifを開いた時はそのままJSONのテキストエディタで開く", async ({ workbench }) => {
    await workbench.openWorkspaceFile("other/eslint.sarif")

    await expect(workbench.editorTab(/^eslint\.sarif/u)).toBeVisible()
    await expect(workbench.activeEditorText).toContainText('"version": "2.1.0"')
  })
})

test.describe("読み込めなかった実行", () => {
  test.use({ files: { ".review-history/20261211-081300-0a1b.reviewdesk.sarif": "{ broken" } })

  test("行をクリックすると、読み込めなかった理由が概要に出る", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await expect(workbench.treeItem(view, /Could not load/u)).not.toHaveAttribute("title")
    const preview = await workbench.openRunOverview(view, /Could not load/u)

    await expect(preview.getByRole("heading", { level: 1, name: /could not be loaded/u })).toBeVisible()
    await expect(preview.getByRole("heading", { level: 2, name: "Reason" })).toBeVisible()
    await expect(preview.locator("pre code")).not.toBeEmpty()
    await expect(preview.getByText(/20261211-081300-0a1b\.reviewdesk\.sarif/u)).toBeVisible()
  })
})

test.describe("履歴が無い場合", () => {
  test("レビューの始め方を案内する", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await expect(view.getByText(/Type \/swarm-review in the chat/u)).toBeVisible()
  })

  test("歯車のボタンで、この拡張機能の設定だけを開く", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await view.getByRole("button", { name: "Open Settings" }).click()
    await expect(workbench.setting("History Folder")).toBeVisible()
  })
})

test.describe("フォルダを開いていない場合", () => {
  test.use({ openFolder: false })

  test("フォルダを開くよう案内し、開くボタンを出す", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await expect(view.getByText("Open a folder to see its review history.")).toBeVisible()
    await expect(view.getByRole("button", { name: "Open Folder" })).toBeVisible()
    await expect(view.getByText(/Type \/swarm-review in the chat/u)).toHaveCount(0)
  })
})

test.describe("履歴フォルダの設定がワークスペースの外を指す場合", () => {
  test.use({ files: folderRun, settings: { "reviewdesk.historyFolder": "../outside" } })

  test("既定の履歴フォルダを使うことを知らせ、既定の履歴フォルダの実行を並べる", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await expect(
      view.getByText(/reviewdesk\.historyFolder is not a relative path inside the workspace folder, so \.review-history is used/u)
    ).toBeVisible()
    await expect(workbench.treeItem(view, /1 needs action · src/u)).toBeVisible()
  })
})

const resultEntryOf = (files: Readonly<Record<string, string>>): readonly [string, string] => {
  const result = Object.entries(files).find(([path]) => path.startsWith(".review-history/") && path.endsWith(".reviewdesk.sarif"))

  if (result === undefined) {
    throw new TypeError("結果ファイルが見つかりません")
  }

  return result
}

const resultOf = (files: Readonly<Record<string, string>>): string => resultEntryOf(files)[1]

const resultPathOf = (files: Readonly<Record<string, string>>): string => resultEntryOf(files)[0]

const putResult = async (workspace: string, id: string, content: string): Promise<void> => {
  await writeFiles(workspace, { [`.review-history/${id}.reviewdesk.sarif.tmp`]: content })
  await rename(join(workspace, `.review-history/${id}.reviewdesk.sarif.tmp`), join(workspace, `.review-history/${id}.reviewdesk.sarif`))
}

test.describe("結果ファイルの変化", () => {
  const welcome = /Type \/swarm-review in the chat/u
  const run = /1 needs action · src · 1 finding in 1 file/u

  test("履歴フォルダが無い所に結果ファイルを置くと一覧に出て、増やすと増え、1つ消すと減り、フォルダごと消すと空になる。読み直しのボタンは無い", async ({
    workbench,
    workspace
  }) => {
    const view = await workbench.openHistory()
    await expect(view.getByText(welcome)).toBeVisible()
    await expect(view.getByRole("button", { name: /Refresh/u })).toHaveCount(0)

    await putResult(workspace, "20261214-010000-0001", resultOf(folderRun))
    await expect(workbench.treeItem(view, run)).toHaveCount(1)

    await putResult(workspace, "20261214-020000-0002", resultOf(folderRun))
    await expect(workbench.treeItem(view, run)).toHaveCount(2)

    await rm(join(workspace, ".review-history/20261214-010000-0001.reviewdesk.sarif"))
    await expect(workbench.treeItem(view, run)).toHaveCount(1)

    await rm(join(workspace, ".review-history"), { recursive: true })
    await expect(view.getByText(welcome)).toBeVisible()
  })
})

const fileExists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

test.describe("実行の削除", () => {
  test.use({ files: folderRun, settings: { "window.dialogStyle": "custom" } })

  const run = /1 needs action · src · 1 finding in 1 file/u

  test("確認でキャンセルすると、結果ファイルも履歴の行も残る", async ({ workbench, workspace }) => {
    const view = await workbench.openHistory()
    await workbench.contextMenu(workbench.treeItem(view, run), "Delete Review")
    await expect(workbench.dialog).toContainText("Delete the review")
    await workbench.answerDialog("Cancel")

    await expect(workbench.treeItem(view, run)).toHaveCount(1)
    expect(await fileExists(join(workspace, resultPathOf(folderRun)))).toBe(true)
  })

  test("確認で削除すると、結果ファイルが消え、履歴の行も消える", async ({ workbench, workspace }) => {
    const view = await workbench.openHistory()
    await workbench.deleteReview(workbench.treeItem(view, run))

    await expect(workbench.treeItem(view, run)).toHaveCount(0)
    await expect.poll(() => fileExists(join(workspace, resultPathOf(folderRun)))).toBe(false)
  })
})
