import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { isObject } from "../core/json-reader.ts"
import { TestFiles, testLayer, type TestOptions } from "../layers/test/index.ts"
import { beginRun, type BeginOptions } from "./begin-run.ts"

const START = Date.UTC(2026, 11, 11, 8, 13, 0)
const RUN = ".review-history/20261211T081300Z-0001"

const workspace: TestOptions["files"] = {
  "review-criteria/naming.md": "# 命名規則\n",
  "review-criteria/security/input.md": "# 入力検証\n",
  "review-criteria/notes.txt": "観点ではない",
  "src/app/main.c": "int tmp2;\n",
  "src/app/clean.c": "int ok;\n",
  "src/app/logo.png": new Uint8Array([0x89, 0x50, 0, 1]),
  "src/node_modules/x/index.js": "skip",
  "src/.git/HEAD": "skip",
  "v1/same.c": "same\n",
  "v1/mod.c": "old\n",
  "v1/del.c": "gone\n",
  "v2/same.c": "same\n",
  "v2/mod.c": "new\n",
  "v2/add.c": "added\n",
  "sjis/a.c": new Uint8Array([0x82, 0xa0, 0x0a])
}

const options = (overrides: Partial<BeginOptions>): BeginOptions => ({
  kind: "folder",
  targets: ["src"],
  criteriaFolder: "review-criteria",
  historyFolder: ".review-history",
  tool: { name: "swarm-review", version: "0.1.0" },
  ...overrides
})

const text = (files: ReadonlyMap<string, Uint8Array>, path: string): string | undefined => {
  const bytes = files.get(path)
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
}

const failureOf = (exit: Exit.Exit<unknown, unknown>): unknown =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

describe("beginRun", () => {
  it.effect("フォルダの中のテキストファイルと観点を写し、作業状態を置く", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({}))
      const files = yield* (yield* TestFiles).read

      expect(result.runDirectory).toBe(RUN)
      expect(result.manifest.criteria).toStrictEqual([
        { id: "naming", name: "命名規則", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json" },
        { id: "security/input", name: "入力検証", snapshot: "criteria/security/input.md", findings: ".work/findings/security__input.json" }
      ])
      expect(result.manifest.files).toStrictEqual([
        { path: "src/app/clean.c", snapshot: "snapshot/src/app/clean.c", encoding: "utf-8" },
        { path: "src/app/main.c", snapshot: "snapshot/src/app/main.c", encoding: "utf-8" }
      ])
      expect(result.skipped).toStrictEqual(["snapshot/src/app/logo.png"])
      expect(text(files, `${RUN}/snapshot/src/app/main.c`)).toBe("int tmp2;\n")
      expect(text(files, `${RUN}/criteria/security/input.md`)).toBe("# 入力検証\n")
      expect(text(files, `${RUN}/.work/manifest.json`)).toContain('"runId": "20261211T081300Z-0001"')
      expect([...files.keys()].some((path) => path.includes("node_modules") && path.startsWith(RUN))).toBe(false)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("差分では、違うファイルだけを変更前と変更後に分けて写す", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({ kind: "diff", targets: ["v1", "v2"] }))

      expect(result.manifest.diff).toStrictEqual({
        before: "v1",
        after: "v2",
        pairs: [
          { path: "add.c", status: "added" },
          { path: "del.c", status: "deleted" },
          { path: "mod.c", status: "modified" }
        ]
      })
      expect(result.manifest.files.map((file) => [file.path, file.side, file.snapshot])).toStrictEqual([
        ["add.c", "after", "snapshot/after/add.c"],
        ["del.c", "before", "snapshot/before/del.c"],
        ["mod.c", "before", "snapshot/before/mod.c"],
        ["mod.c", "after", "snapshot/after/mod.c"]
      ])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("beginRun の失敗", () => {
  it.effect("UTF-8でないファイルは、文字コードの指定を求める", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.exit(beginRun(options({ kind: "file", targets: ["sjis/a.c"] })))
      expect(failureOf(failed)).toMatchObject({ _tag: "UnknownEncoding", paths: ["snapshot/sjis/a.c"] })

      const result = yield* beginRun(options({ kind: "file", targets: ["sjis/a.c", "src/app/main.c"], encoding: "shift_jis" }))
      expect(result.manifest.files.map((file) => file.encoding)).toStrictEqual(["shift_jis", "utf-8"])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("知らない文字コードの指定を受け付けない", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.exit(beginRun(options({ kind: "file", targets: ["sjis/a.c"], encoding: "no-such" })))
      expect(failureOf(failed)).toMatchObject({ _tag: "UnknownEncoding" })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("観点が無い、または対象が種類に合わなければ始めない", () =>
    Effect.gen(function* () {
      const cases = [
        options({ criteriaFolder: "none" }),
        options({ targets: ["src", "v1"] }),
        options({ targets: [] }),
        options({ kind: "file", targets: [] }),
        options({ kind: "diff", targets: ["v1"] }),
        options({ targets: ["empty"] })
      ]
      const tags = yield* Effect.forEach(cases, (input) =>
        Effect.exit(beginRun(input)).pipe(
          Effect.map((exit) => {
            const failure = failureOf(exit)
            return isObject(failure) ? failure["_tag"] : undefined
          })
        )
      )
      expect(tags).toStrictEqual(["NoCriteria", "InvalidTarget", "InvalidTarget", "InvalidTarget", "InvalidTarget", "InvalidTarget"])
      expect(yield* Effect.exit(beginRun(options({ kind: "file", targets: ["nope.c"] }))).pipe(Effect.map(failureOf))).toMatchObject({
        _tag: "FileAccessFailed",
        path: "nope.c"
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})
