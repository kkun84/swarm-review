import { expect, type Locator, type Page } from "@playwright/test"

const MENU_CLICK_DELAY_MS = 300

export class Workbench {
  private readonly window: Page

  constructor(window: Page) {
    this.window = window
  }

  async type(text: string): Promise<void> {
    await this.window.keyboard.type(text)
  }

  editorTab(name: string | RegExp): Locator {
    return this.window.getByRole("tab", { name })
  }

  async openHistory(): Promise<Locator> {
    const activityBar = this.window.locator(".part.activitybar")
    const icon = activityBar.getByRole("tab", { name: /^Swarm Review/u })
    const overflow = activityBar.getByRole("tab", { name: "Additional Views" })
    await expect(icon.or(overflow).first()).toBeVisible()

    if (await icon.isVisible()) {
      await icon.click()
    } else {
      await overflow.click()
      await this.window.getByRole("menuitemcheckbox", { name: "Swarm Review" }).click({ delay: MENU_CLICK_DELAY_MS })
    }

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

  setting(title: string): Locator {
    return this.window.locator(".settings-editor").getByText(title, { exact: true })
  }

  get diffEditor(): Locator {
    return this.window.locator(".monaco-diff-editor").first()
  }
}
