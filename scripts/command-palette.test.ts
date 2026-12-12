import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

const REPO_ROOT = resolve(import.meta.dirname, "..")

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined)

const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : [])

describe("コマンドパレット", () => {
  const contributes = field(JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8")), "contributes")
  const commands = list(field(contributes, "commands")).map((command) => field(command, "command"))
  const hidden = new Set(
    list(field(field(contributes, "menus"), "commandPalette")).flatMap((entry) =>
      field(entry, "when") === "false" ? [field(entry, "command")] : []
    )
  )

  it("拡張のコマンドを読み取れる", () => {
    expect(commands).toContain("swarmReview.refresh")
  })

  it("拡張のコマンドをコマンドパレットに出さない。操作は画面のボタンと設定画面から行う", () => {
    expect(commands.filter((command) => !hidden.has(command))).toStrictEqual([])
  })

  it("キーボードショートカットを割り当てない", () => {
    expect(field(contributes, "keybindings")).toBeUndefined()
  })
})
