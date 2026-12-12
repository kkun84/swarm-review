import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { renderSarif } from "../core/review-run.ts"
import { contentsOf, sampleRun } from "../layers/test/runs.ts"
import { TestFiles, testLayer } from "../layers/test/index.ts"
import { checkRun, deleteRun, listRuns, readSnapshot } from "./history.ts"
import { FileAccessFailed, NotARun } from "./errors.ts"

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

const RUN = ".review-history/20261210T090000Z-0001.sarif"

const files = {
  [RUN]: renderSarif(sampleRun),
  ".review-history/20261211T090000Z-0002.sarif.tmp": "{",
  ".review-history/20261209T090000Z-0003.sarif": "{",
  ".review-history/20261208T090000Z-0004.sarif": "unreadable",
  ".review-history/20261207T090000Z-0005.sarif": JSON.stringify({ runs: [{ properties: { reviewRun: { formatVersion: 2 } } }] }),
  ".review-history/20261206T090000Z-0006.sarif/x.sarif": renderSarif(sampleRun),
  ".review-history/stray.txt": "not a run",
  "other/20261201T000000Z-0009.sarif": renderSarif(sampleRun),
  "secret.txt": "outside"
}

describe("listRuns", () => {
  it.effect("履歴フォルダの直下の.sarifを新しい順に読み、読めない実行も挙げる", () =>
    Effect.gen(function* () {
      const runs = yield* listRuns()
      expect(runs.map((run) => [run.id, run.status])).toStrictEqual([
        ["20261210T090000Z-0001", "complete"],
        ["20261209T090000Z-0003", "invalid"],
        ["20261208T090000Z-0004", "invalid"],
        ["20261207T090000Z-0005", "invalid"]
      ])
      expect(runs[0]).toMatchObject({ file: RUN, run: { kind: "paths" } })
      expect(runs[1]).toMatchObject({ newerFormat: false })
      expect(runs[2]).toMatchObject({ reason: "test", newerFormat: false })
      expect(runs[3]).toMatchObject({ newerFormat: true })
    }).pipe(Effect.provide(testLayer({ files, failingPaths: [".review-history/20261208T090000Z-0004.sarif"] })))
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
            ".review-history/20261210T090000Z-0003.sarif": "{}",
            ".review-history/20261208T090000Z-0001.sarif": "{}",
            ".review-history/20261211T090000Z-0004.sarif": "{}",
            ".review-history/20261209T090000Z-0002.sarif": "{}"
          }
        })
      )
    )
  )

  it.effect("設定の履歴フォルダを読む", () =>
    Effect.gen(function* () {
      expect((yield* listRuns()).map((run) => [run.file, run.status])).toStrictEqual([["other/20261201T000000Z-0009.sarif", "complete"]])
    }).pipe(Effect.provide(testLayer({ files, settings: { historyFolder: "other" } })))
  )

  it.effect("履歴フォルダが無ければ空", () =>
    Effect.gen(function* () {
      expect(yield* listRuns()).toStrictEqual([])
    }).pipe(Effect.provide(testLayer({ files, settings: { historyFolder: "none" } })))
  )
})

describe("readSnapshot", () => {
  it.effect("結果のartifactsから、uriの合うファイルの中身を読む", () =>
    Effect.gen(function* () {
      expect(yield* readSnapshot(RUN, "snapshot/src/app/main.c")).toBe(contentsOf("src/app/main.c"))
    }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect.each([
    { file: RUN, uri: "snapshot/none.c", detail: "artifactsにsnapshot/none.cがありません" },
    { file: ".review-history/20261211T090000Z-0002.sarif", uri: "snapshot/a.c", detail: "not found" },
    { file: ".review-history/20261207T090000Z-0005.sarif", uri: "snapshot/a.c", detail: "新しい形式です(formatVersion 2)" }
  ])("読めない中身($uri in $file)は、理由を添えて失敗する", ({ file, uri, detail }) =>
    Effect.gen(function* () {
      const failure = failureOf(yield* Effect.exit(readSnapshot(file, uri)))
      expect(failure).toBeInstanceOf(FileAccessFailed)
      expect(failure).toMatchObject({ path: file, detail })
    }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect.each([
    "",
    "secret.txt",
    ".review-history",
    ".review-history/stray.txt",
    ".review-history/../other/20261201T000000Z-0009.sarif",
    "other/20261201T000000Z-0009.sarif",
    ".review-history/20261211T090000Z-0002.sarif.tmp",
    ".review-history/.sarif",
    ".review-history/20261206T090000Z-0006.sarif/x.sarif"
  ])("履歴フォルダの直下の結果でないもの(%s)は読まない", (file) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(readSnapshot(file, "snapshot/a.c"))
      expect(failureOf(exit)).toStrictEqual(new NotARun({ file }))
    }).pipe(Effect.provide(testLayer({ files })))
  )
})

describe("deleteRun", () => {
  it.effect("結果のファイルをごみ箱に移す", () =>
    Effect.gen(function* () {
      yield* deleteRun(RUN, { trash: true })
      const state = yield* (yield* TestFiles).state
      expect(state.files.has(RUN)).toBe(false)
      expect(state.files.size).toBe(Object.keys(files).length - 1)
      expect(state.trashed).toStrictEqual([RUN])
    }).pipe(Effect.provide(testLayer({ files })))
  )

  it.effect("ごみ箱を使えなければ失敗し、完全に削除する指定なら消す", () =>
    Effect.gen(function* () {
      expect(failureOf(yield* Effect.exit(deleteRun(RUN, { trash: true })))).toBeInstanceOf(FileAccessFailed)
      yield* deleteRun(RUN, { trash: false })
      const state = yield* (yield* TestFiles).state
      expect(state.files.has(RUN)).toBe(false)
      expect(state.trashed).toStrictEqual([])
    }).pipe(Effect.provide(testLayer({ files, trashUnavailable: true })))
  )

  it.effect("履歴フォルダの直下の結果でなければ、何も消さない", () =>
    Effect.gen(function* () {
      for (const file of ["", "src", ".review-history", ".review-history/stray.txt", "other/20261201T000000Z-0009.sarif"]) {
        expect(failureOf(yield* Effect.exit(deleteRun(file, { trash: false })))).toBeInstanceOf(NotARun)
      }

      expect((yield* (yield* TestFiles).read).size).toBe(Object.keys(files).length)
    }).pipe(Effect.provide(testLayer({ files })))
  )
})

describe("checkRun", () => {
  it.effect("履歴フォルダの直下の結果だけを通す", () =>
    Effect.gen(function* () {
      expect(yield* checkRun(RUN)).toBe(RUN)
      expect(failureOf(yield* Effect.exit(checkRun("src")))).toStrictEqual(new NotARun({ file: "src" }))
    }).pipe(Effect.provide(testLayer({ files })))
  )
})
