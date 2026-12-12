import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { useTempDir } from "../shared/temp-dir.ts"
import { isHandWrittenScript, run } from "./cli.ts"

const dir = useTempDir("lint-no-comments-")

describe("run", () => {
  it("コメントがあれば終了コード1で場所を示す", () => {
    const file = dir.write("a.ts", `// note\nexport const x = 1\n`)
    const { output, exitCode } = run([file])
    expect(exitCode).toBe(1)
    expect(output).toContain("a.ts:1:1: comment is not allowed")
    expect(output).toContain("no-comments: 1 violation(s) found")
    expect(output).toContain("名前、型、関数とモジュールの分け方、テストで表す")
  })

  it("コメントが無ければ終了コード0", () => {
    expect(run([dir.write("clean.ts", "export const x = 1\n")]).exitCode).toBe(0)
  })

  it("設定ファイルとMarkdownは検査しない", () => {
    dir.write("a.jsonc", `{ // note\n}\n`)
    dir.write("a.yml", "# note\n")
    dir.write("a.md", `// prose\n`)
    expect(run([dir.root()]).exitCode).toBe(0)
  })
})

describe("isHandWrittenScript", () => {
  it("ビルドで作るスキルの書き出しスクリプトを除く", () => {
    const repo = resolve(import.meta.dirname, "../../..")
    expect(isHandWrittenScript(resolve(repo, "skills/swarm-review/scripts/swarm-review.mjs"))).toBe(false)
    expect(isHandWrittenScript(resolve(repo, "src/core/paths.ts"))).toBe(true)
    expect(isHandWrittenScript(resolve(repo, "skills/swarm-review/SKILL.md"))).toBe(false)
  })

  it("レビューを試すためのサンプルを除く", () => {
    const repo = resolve(import.meta.dirname, "../../..")
    expect(isHandWrittenScript(resolve(repo, "examples/ts-web/src/api.ts"))).toBe(false)
    expect(isHandWrittenScript(resolve(repo, "examples/ts-web/src/components/Avatar.tsx"))).toBe(false)
  })
})
