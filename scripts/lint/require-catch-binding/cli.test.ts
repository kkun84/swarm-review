import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { useTempDir } from "../shared/temp-dir.ts"
import { isInScope, run } from "./cli.ts"

const dir = useTempDir("lint-require-catch-binding-")
const repo = resolve(import.meta.dirname, "../../..")

describe("run", () => {
  it("src、scripts、e2eの外のファイルは検査しない", () => {
    expect(
      run([dir.write("a.ts", "export const f = (): number => {\n  try {\n    return 1\n  } catch {\n    return 0\n  }\n}\n")]).exitCode
    ).toBe(0)
  })

  it("リポジトリに違反が無い", () => {
    expect(run([resolve(repo, "src"), resolve(repo, "scripts"), resolve(repo, "e2e")])).toStrictEqual({
      output: "require-catch-binding: no violations found\n",
      exitCode: 0
    })
  })
})

describe("isInScope", () => {
  it("src、scripts、e2eのTypeScriptだけを対象にする", () => {
    expect(
      ["src/core/paths.ts", "scripts/build.ts", "e2e/vscode.ts", "examples/ts-web/src/api.ts", "README.md"].map((path) =>
        isInScope(resolve(repo, path))
      )
    ).toStrictEqual([true, true, true, false, false])
  })
})
