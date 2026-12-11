import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { useTempDir } from "../shared/temp-dir.ts"
import { isInScope, run } from "./cli.ts"

const dir = useTempDir("lint-errors-as-values-")
const repo = resolve(import.meta.dirname, "../../..")

describe("run", () => {
  it("coreとservicesの外のファイルは検査しない", () => {
    expect(run([dir.write("a.ts", 'export const f = (): never => {\n  throw new Error("x")\n}\n')]).exitCode).toBe(0)
  })

  it("リポジトリのcoreとservicesに違反が無い", () => {
    expect(run([resolve(repo, "src")])).toStrictEqual({ output: "errors-as-values: no violations found\n", exitCode: 0 })
  })
})

describe("isInScope", () => {
  it("coreとservicesの、テストでないTypeScriptだけを対象にする", () => {
    expect(
      ["src/core/paths.ts", "src/services/history.ts", "src/core/paths.test.ts", "src/layers/test/oracles.ts", "scripts/build.ts"].map(
        (path) => isInScope(resolve(repo, path))
      )
    ).toStrictEqual([true, true, false, false, false])
  })
})
