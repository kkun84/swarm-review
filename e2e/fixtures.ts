import { test as base } from "@playwright/test"
import { Workbench } from "./pages/workbench.ts"
import { launch, type Editor, type SettingValue } from "./vscode.ts"

interface Options {
  readonly settings: Readonly<Record<string, SettingValue>>
  readonly files: Readonly<Record<string, string>>
  readonly openFolder: boolean
}

interface Fixtures {
  readonly editor: Editor
  readonly workbench: Workbench
  readonly workspace: string
}

export const test = base.extend<Options & Fixtures>({
  settings: [{}, { option: true }],
  files: [{}, { option: true }],
  openFolder: [true, { option: true }],
  editor: async ({ settings, files, openFolder }, use) => {
    const editor = await launch({ settings, files, openFolder })
    await use(editor)
    await editor.close()
  },
  workbench: async ({ editor }, use) => {
    await editor.window.locator(".monaco-workbench").waitFor()
    await use(new Workbench(editor.window))
  },
  workspace: async ({ editor }, use) => {
    await use(editor.workspace)
  }
})

export { expect } from "@playwright/test"
