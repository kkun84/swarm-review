import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"

const REPO_ROOT = resolve(import.meta.dirname, "..")

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    contributes: Schema.Struct({
      commands: Schema.Array(Schema.Struct({ command: Schema.String })),
      menus: Schema.Struct({
        commandPalette: Schema.Array(Schema.Struct({ command: Schema.String, when: Schema.optional(Schema.String) }))
      }),
      keybindings: Schema.optional(Schema.Array(Schema.Struct({ command: Schema.String })))
    })
  })
)

describe("コマンドパレット", () => {
  const { contributes } = Schema.decodeSync(PackageJson)(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8"))
  const commands = contributes.commands.map((entry) => entry.command)

  const hidden = new Set(contributes.menus.commandPalette.flatMap((entry) => (entry.when === "false" ? [entry.command] : [])))

  it("拡張のコマンドを読み取れる", () => {
    expect(commands).toContain("swarmReview.refresh")
  })

  it("拡張のコマンドをコマンドパレットに出さない。操作は画面のボタンと設定画面から行う", () => {
    expect(commands.filter((command) => !hidden.has(command))).toStrictEqual([])
  })

  it("キーボードショートカットを割り当てない", () => {
    expect(contributes.keybindings).toBeUndefined()
  })
})
