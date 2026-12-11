// VS Codeの画面の操作をまとめたページオブジェクト。
// VS Codeの画面の構造は公開APIではないので、版が変わって壊れたらここだけを直す。
import { expect, type Locator, type Page } from "@playwright/test"

export class Workbench {
  private readonly window: Page

  constructor(window: Page) {
    this.window = window
  }

  /** コマンドパレットからコマンドを実行する。`title`で絞り込み、`name`に合う候補を選ぶ。 */
  async runCommand(title: string, name: RegExp = new RegExp(`^${title}`, "u")): Promise<void> {
    const option = this.window.getByRole("option", { name })
    // 起動の直後は、拡張機能のコマンドがまだパレットに載っていないことがある。載るまで開き直す。
    await expect(async () => {
      await this.window.keyboard.press("Escape")
      await this.window.keyboard.press("F1")
      await this.quickInput.fill(`>${title}`, { timeout: 2000 })
      await expect(option).toBeVisible({ timeout: 2000 })
    }).toPass({ timeout: 30_000 })
    await option.click()
  }

  /** キーボードで文字を打つ。 */
  async type(text: string): Promise<void> {
    await this.window.keyboard.type(text)
  }

  /** エディタのタブ。 */
  editorTab(name: string | RegExp): Locator {
    return this.window.getByRole("tab", { name })
  }

  /** Swarm Reviewの履歴ビューを開く。 */
  async openHistory(): Promise<Locator> {
    // アクティビティバーの項目は、ウィンドウが狭いと「Additional Views」に隠れるので、コマンドで開く。
    await this.runCommand("Focus on Review History View", /Focus on Review History View/u)
    const view = this.window.locator(".part.sidebar")
    await expect(view.getByRole("heading", { name: /Review History/u })).toBeVisible()
    return view
  }

  /** ツリーの行。 */
  treeItem(container: Locator, name: string | RegExp): Locator {
    return container.getByRole("treeitem", { name })
  }

  /** いま操作しているエディタの本文。 */
  get activeEditorText(): Locator {
    return this.window.locator(".editor-group-container.active .monaco-editor .view-lines").first()
  }

  /** エディタの中に出たコメントのスレッド。 */
  commentThread(text: string | RegExp): Locator {
    return this.window.locator(".review-widget").filter({ hasText: text })
  }

  /** 差分エディタ。 */
  get diffEditor(): Locator {
    return this.window.locator(".monaco-diff-editor").first()
  }

  private get quickInput(): Locator {
    return this.window.locator(".quick-input-widget").getByRole("textbox")
  }
}
