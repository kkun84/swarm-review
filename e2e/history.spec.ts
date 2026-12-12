import { expect, test } from "./fixtures.ts"
import { reviewedWorkspace } from "./review-runs.ts"

const criteria = {
  "review-criteria/naming.md": "# 命名規則\n変数名は役割を表す。\n",
  "review-criteria/security/input.md": "# 入力検証\n"
}

const fixmeCommentsOnWeb = (): void => {
  test.fixme(({ extensionKind }) => extensionKind === "web", "web版の拡張ホストでコメントのスレッドが表示されない")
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
  files: { ...criteria, "v1/mod.c": "int old;\n", "v2/mod.c": "int renamed;\n" },
  begin: ["--criteria", "review-criteria", "--diff"],
  diff: { before: { path: "v1" }, after: { path: "v2" }, changes: [{ status: "modified", before: "mod.c", after: "mod.c" }] },
  findings: {
    naming: [{ file: "mod.c", side: "after", startLine: 1, message: "renamedの意味が広い。" }],
    "security/input": [{ file: "mod.c", side: "before", startLine: 1, message: "変更前の指摘。" }]
  }
})

test.describe("フォルダのレビュー", () => {
  test.use({ files: folderRun })

  test.describe("指摘のコメント", () => {
    fixmeCommentsOnWeb()

    test("履歴から指摘を開くと、レビュー時点のコードが読み取り専用で開き、指摘がコメントで出る", async ({ workbench }) => {
      const view = await workbench.openHistory()
      const run = workbench.treeItem(view, /Files · 1 findings \/ 1 files/u)
      await run.click()
      await workbench.treeItem(view, /命名規則: tmp2は役割が読み取れない。/u).click()

      await expect(workbench.editorTab(/main\.c/u)).toBeVisible()
      await expect(workbench.activeEditorText).toContainText("int tmp2 = 0;")
      await expect(workbench.commentThread("tmp2は役割が読み取れない。")).toBeVisible()

      await workbench.activeEditorText.click()
      await workbench.type("EDITED")
      await expect(workbench.activeEditorText).not.toContainText("EDITED")
    })
  })

  test("指摘の無いファイルは、ツリーに出ない", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await workbench.treeItem(view, /Files · /u).click()
    await expect(workbench.treeItem(view, /^main\.c/u)).toBeVisible()
    await expect(workbench.treeItem(view, /^clean\.c/u)).toHaveCount(0)
  })
})

test.describe("差分のレビュー", () => {
  test.use({ files: diffRun })
  fixmeCommentsOnWeb()

  test("ファイルを開くと差分ビューになり、変更前と変更後の両方に指摘が出る", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await workbench.treeItem(view, /Diff · 2 findings/u).click()
    await workbench.treeItem(view, /^mod\.c/u).click()

    await expect(workbench.diffEditor).toBeVisible()
    await expect(workbench.commentThread("renamedの意味が広い。")).toBeVisible()
    await expect(workbench.commentThread("変更前の指摘。")).toBeVisible()
  })
})

test.describe("履歴が無い場合", () => {
  test("レビューの始め方を案内する", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await expect(view.getByText(/Type \/swarm-review in the chat/u)).toBeVisible()
  })

  test("歯車のボタンで、この拡張の設定だけを開く", async ({ workbench }) => {
    const view = await workbench.openHistory()
    await view.getByRole("button", { name: "Open Settings" }).click()
    await expect(workbench.setting("History Folder")).toBeVisible()
  })
})
