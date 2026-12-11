import { expect, type Locator, type Page } from "@playwright/test"

export class Workbench {
  private readonly window: Page

  constructor(window: Page) {
    this.window = window
  }

  async runCommand(title: string, name: RegExp = new RegExp(`^${title}`, "u")): Promise<void> {
    const option = this.window.getByRole("option", { name })
    await expect(async () => {
      await this.window.keyboard.press("Escape")
      await this.window.keyboard.press("F1")
      await this.quickInput.fill(`>${title}`, { timeout: 2000 })
      await expect(option).toBeVisible({ timeout: 2000 })
    }).toPass({ timeout: 30_000 })
    await option.click()
  }

  async type(text: string): Promise<void> {
    await this.window.keyboard.type(text)
  }

  editorTab(name: string | RegExp): Locator {
    return this.window.getByRole("tab", { name })
  }

  async openHistory(): Promise<Locator> {
    await this.runCommand("Focus on Review History View", /Focus on Review History View/u)
    const view = this.window.locator(".part.sidebar")
    await expect(view.getByRole("heading", { name: /Review History/u })).toBeVisible()
    return view
  }

  treeItem(container: Locator, name: string | RegExp): Locator {
    return container.getByRole("treeitem", { name })
  }

  get activeEditorText(): Locator {
    return this.window.locator(".editor-group-container.active .monaco-editor .view-lines").first()
  }

  commentThread(text: string | RegExp): Locator {
    return this.window.locator(".review-widget").filter({ hasText: text })
  }

  get diffEditor(): Locator {
    return this.window.locator(".monaco-diff-editor").first()
  }

  private get quickInput(): Locator {
    return this.window.locator(".quick-input-widget").getByRole("textbox")
  }
}
