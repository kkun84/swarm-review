import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { renderSarif } from "../core/review-run.ts"
import { sampleRun } from "../layers/test/runs.ts"
import { TestFiles, testLayer } from "../layers/test/index.ts"
import { checkRun, deleteRun, listRuns, readSnapshot } from "./history.ts"
import { FileAccessFailed, NotARun } from "./errors.ts"

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

const RUN = ".review-history/20261210T090000Z-0001"

const files = {
  [`${RUN}/results.sarif`]: renderSarif(sampleRun),
  [`${RUN}/snapshot/src/app/main.c`]: new Uint8Array([0x82, 0xa0]),
  ".review-history/20261211T090000Z-0002/criteria/a.md": "# a\n",
  ".review-history/20261209T090000Z-0003/results.sarif": "{",
  ".review-history/20261208T090000Z-0004/results.sarif": "unreadable",
  ".review-history/20261207T090000Z-0005/results.sarif": JSON.stringify({ runs: [{ properties: { reviewRun: { formatVersion: 2 } } }] }),
  ".review-history/stray.txt": "not a run",
  "other/20261201T000000Z-0009/results.sarif": renderSarif(sampleRun),
  "secret.txt": "outside"
}

describe("listRuns", () => {
  it.effect("実行を新しい順に読み、未完成と読めない実行も挙げる", () =>
    Effect.gen(function* () {
      const runs = yield* listRuns()
      expect(runs.map((run) => [run.id, run.status])).toStrictEqual([
        ["20261211T090000Z-0002", "incomplete"],
        ["20261210T090000Z-0001", "complete"],
        ["20261209T090000Z-0003", "invalid"],
        ["20261208T090000Z-0004", "invalid"],
        ["20261207T090000Z-0005", "invalid"]
      ])
      expect(runs[1]).toMatchObject({ directory: RUN, run: { kind: "folder" } })
      expect(runs[2]).toMatchObject({ newerFormat: false })
      expect(runs[3]).toMatchObject({ reason: "test", newerFormat: false })
      expect(runs[4]).toMatchObject({ newerFormat: true })
    }).pipe(Effect.provide(testLayer({ files, failingPaths: [".review-history/20261208T090000Z-0004/results.sarif"] })))
  )

  it.effect("履歴フォルダの並びによらず、新しい順に並べる", () =>
    Effect.gen(function* () {
      expect((yield* listRuns()).map((run) => run.id)).toStrictEqual([
        "20261211T090000Z-0004",
        "20261210T090000Z-0003",
        "20261209T090000Z-0002",
        "20261208T090000Z-0001"
      ])
    }).pipe(
      Effect.provide(
        testLayer({
          files: {
            ".review-history/20261210T090000Z-0003/.work/manifest.json": "{}",
            ".review-history/20261208T090000Z-0001/.work/manifest.json": "{}",
            ".review-history/20261211T090000Z-0004/.work/manifest.json": "{}",
            ".review-history/20261209T090000Z-0002/.work/manifest.json": "{}"
          }
        })
      )
    )
  )

  it.effect("設定の履歴フォルダを読む", () =>
    Effect.gen(function* () {
      expect((yield* listRuns()).map((run) => [run.directory, run.status])).toStrictEqual([["other/20261201T000000Z-0009", "complete"]])
    }).pipe(Effect.provide(testLayer({ files, settings: { historyFolder: "other" } })))
  )

  it.effect("履歴フォルダが無ければ空", () =>
    Effect.gen(function* () {
      expect(yield* listRuns()).toStrictEqual([])
    }).pipe(Effect.provide(testLayer({ files, settings: { historyFolder: "none" } })))
  )
})

describe("readSnapshot", () => {
  it.effect("指定の文字コードで読む", () =>
    Effect.gen(function* () {
      expect(yield* readSnapshot(RUN, "snapshot/src/app/main.c", "shift_jis")).toBe("あ")
    }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect("実行ディレクトリの外を指すuriは、読みに行かずに拒む", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(readSnapshot(RUN, "../20261211T090000Z-0002/criteria/a.md", "utf-8"))
      expect(failureOf(exit)).toBeInstanceOf(FileAccessFailed)
      expect(failureOf(exit)).toMatchObject({ detail: "実行ディレクトリの外を指しています" })
    }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect.each(["", "secret.txt", ".review-history", ".review-history/../other", "other/20261201T000000Z-0009", `${RUN}/snapshot`])(
    "履歴フォルダの直下の実行でないディレクトリ(%s)は読まない",
    (directory) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(readSnapshot(directory, "results.sarif", "utf-8"))
        expect(failureOf(exit)).toStrictEqual(new NotARun({ directory }))
      }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect("知らない文字コードは、例外にせず型付きのエラーにする", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(readSnapshot(RUN, "snapshot/src/app/main.c", "utf-7"))
      expect(failureOf(exit)).toBeInstanceOf(FileAccessFailed)
      expect(failureOf(exit)).toMatchObject({ detail: "知らない文字コードです(utf-7)" })
    }).pipe(Effect.provide(testLayer({ files })))
  )
})

describe("deleteRun", () => {
  it.effect("実行ディレクトリを中身ごとごみ箱に移す", () =>
    Effect.gen(function* () {
      yield* deleteRun(RUN, { trash: true })
      const state = yield* (yield* TestFiles).state
      expect([...state.files.keys()].some((path) => path.startsWith(RUN))).toBe(false)
      expect([...state.files.keys()]).toContain(".review-history/20261211T090000Z-0002/criteria/a.md")
      expect(state.trashed).toStrictEqual([RUN])
    }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect("ごみ箱を使えなければ失敗し、完全に削除する指定なら消す", () =>
    Effect.gen(function* () {
      expect(failureOf(yield* Effect.exit(deleteRun(RUN, { trash: true })))).toBeInstanceOf(FileAccessFailed)
      yield* deleteRun(RUN, { trash: false })
      const state = yield* (yield* TestFiles).state
      expect([...state.files.keys()].some((path) => path.startsWith(RUN))).toBe(false)
      expect(state.trashed).toStrictEqual([])
    }).pipe(Effect.provide(testLayer({ files, trashUnavailable: true })))
  )

  it.effect("履歴フォルダの直下の実行でなければ、何も消さない", () =>
    Effect.gen(function* () {
      for (const directory of ["", "src", ".review-history", "other/20261201T000000Z-0009"]) {
        expect(failureOf(yield* Effect.exit(deleteRun(directory, { trash: false })))).toBeInstanceOf(NotARun)
      }

      expect((yield* (yield* TestFiles).read).size).toBe(Object.keys(files).length)
    }).pipe(Effect.provide(testLayer({ files })))
  )
})

describe("checkRun", () => {
  it.effect("履歴フォルダの直下の実行だけを通す", () =>
    Effect.gen(function* () {
      expect(yield* checkRun(RUN)).toBe(RUN)
      expect(failureOf(yield* Effect.exit(checkRun("src")))).toStrictEqual(new NotARun({ directory: "src" }))
    }).pipe(Effect.provide(testLayer({ files })))
  )
})
