import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { renderSarif } from "../core/review-run.ts"
import { sampleRun } from "../layers/test/runs.ts"
import { TestFiles, testLayer } from "../layers/test/index.ts"
import { deleteRun, listRuns, readSnapshot } from "./history.ts"

const failureOf = (exit: Exit.Exit<unknown, unknown>): unknown =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

const files = {
  ".review-history/20261210T090000Z-0001/results.sarif": renderSarif(sampleRun),
  ".review-history/20261210T090000Z-0001/snapshot/src/app/main.c": new Uint8Array([0x82, 0xa0]),
  ".review-history/20261211T090000Z-0002/criteria/a.md": "# a\n",
  ".review-history/20261209T090000Z-0003/results.sarif": "{",
  ".review-history/20261208T090000Z-0004/results.sarif": "unreadable",
  ".review-history/stray.txt": "not a run"
}

describe("listRuns", () => {
  it.effect("実行を新しい順に読み、未完成と読めない実行も挙げる", () =>
    Effect.gen(function* () {
      const runs = yield* listRuns()
      expect(runs.map((run) => [run.id, run.status])).toStrictEqual([
        ["20261211T090000Z-0002", "incomplete"],
        ["20261210T090000Z-0001", "complete"],
        ["20261209T090000Z-0003", "invalid"],
        ["20261208T090000Z-0004", "invalid"]
      ])
      expect(runs[1]).toMatchObject({ directory: ".review-history/20261210T090000Z-0001", run: { kind: "folder" } })
      expect(runs[3]).toMatchObject({ reason: "test" })
    }).pipe(Effect.provide(testLayer({ files, failingPaths: [".review-history/20261208T090000Z-0004/results.sarif"] })))
  )

  it.effect("設定の履歴フォルダを読む。無ければ空", () =>
    Effect.gen(function* () {
      expect(yield* listRuns()).toStrictEqual([])
    }).pipe(Effect.provide(testLayer({ files, settings: { historyFolder: "./other/" } })))
  )
})

describe("readSnapshot", () => {
  it.effect("指定の文字コードで読む", () =>
    Effect.gen(function* () {
      expect(yield* readSnapshot(".review-history/20261210T090000Z-0001", "snapshot/src/app/main.c", "shift_jis")).toBe("あ")
    }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect("実行ディレクトリの外は読まない", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        readSnapshot(".review-history/20261210T090000Z-0001", "../20261211T090000Z-0002/criteria/a.md", "utf-8")
      )
      expect(failureOf(exit)).toMatchObject({ _tag: "FileAccessFailed" })
    }).pipe(Effect.provide(testLayer({ files })))
  )
})

describe("deleteRun", () => {
  it.effect("実行ディレクトリを中身ごと消す", () =>
    Effect.gen(function* () {
      yield* deleteRun(".review-history/20261210T090000Z-0001")
      const remaining = [...(yield* (yield* TestFiles).read).keys()]
      expect(remaining.some((path) => path.startsWith(".review-history/20261210T090000Z-0001"))).toBe(false)
      expect(remaining).toContain(".review-history/20261211T090000Z-0002/criteria/a.md")
    }).pipe(Effect.provide(testLayer({ files })))
  )
})
