import { assert, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { parseSarif } from "../core/parse-run.ts"
import { renderSarif } from "../core/review-run.ts"
import { TestFiles, testLayer } from "../layers/test/index.ts"
import { findingGuid, replyFrom, sampleRun } from "../layers/test/runs.ts"
import { ImportRejected, InvalidResultFile, MissingReplyText, ReplyRejected } from "./errors.ts"
import { exportTable, importReplies, listFindings, readResultText, replyToFinding } from "./result-file.ts"

const RESULT = ".review-history/20261213-073503-e688.reviewdesk.sarif"
const NOW = Date.parse("2026-12-14T01:02:03.000Z")
const guid = findingGuid(0)
const agent = { name: "Copilot", kind: "agent" as const }

const layer = (text: string) => testLayer({ files: { [RESULT]: text } })

const writtenRun = Effect.gen(function* () {
  const files = yield* (yield* TestFiles).read
  const parsed = parseSarif(new TextDecoder().decode(files.get(RESULT)))
  assert(parsed.ok)

  return { run: parsed.run, names: [...files.keys()] }
})

describe("listFindings", () => {
  it.effect("結果ファイルの指摘を表示用の値にし、対応を求める数を数える", () =>
    Effect.gen(function* () {
      const list = yield* listFindings(RESULT)

      expect(list.open).toBe(1)
      expect(list.findings.map((view) => [view.guid, view.file, view.startLine, view.state])).toStrictEqual([
        [guid, "src/app/main.c", 42, "open"]
      ])
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("ワークスペースの今のファイルを読み、指摘の行が今どこにあるか、古い指摘かを付ける", () =>
    Effect.gen(function* () {
      const list = yield* listFindings(RESULT)

      expect(list.findings.map((view) => view.anchor)).toStrictEqual([{ kind: "outdated" }])
    }).pipe(Effect.provide(testLayer({ files: { [RESULT]: renderSarif(sampleRun), "src/app/main.c": "int main(void) {}\n" } })))
  )

  it.effect("今のファイルが無ければ、ファイルが消えたとする", () =>
    Effect.gen(function* () {
      const list = yield* listFindings(RESULT)

      expect(list.findings.map((view) => view.anchor)).toStrictEqual([{ kind: "deleted" }])
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("結果ファイルとして読めなければ、理由を返す", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(listFindings(RESULT))).toBeInstanceOf(InvalidResultFile)
    }).pipe(Effect.provide(layer("{")))
  )
})

describe("exportTable", () => {
  it.effect("指摘の一覧をCSVにして書き出し、指摘の数を返す", () =>
    Effect.gen(function* () {
      const exported = yield* exportTable(RESULT, "review.csv")
      const files = yield* (yield* TestFiles).read
      const csv = new TextDecoder("utf-8", { ignoreBOM: true }).decode(files.get("review.csv"))

      expect(exported).toStrictEqual({ rows: 1 })
      expect([...files.keys()]).toStrictEqual([RESULT, "review.csv"])
      expect(csv.startsWith("\uFEFF")).toBe(true)
      expect(
        csv
          .trimEnd()
          .split("\r\n")
          .map((line) => line.split('","')[1])
      ).toStrictEqual(["行", "42"])
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )
})

describe("replyToFinding", () => {
  it.effect("今の時刻で返信を足し、同じ結果ファイルを置き換える", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW)
      const replied = yield* replyToFinding({ resultFile: RESULT, guid, author: agent, action: "complete", text: "直した。" })
      const { run, names } = yield* writtenRun

      const reply = replyFrom({
        id: "00010203-0405-4607-8809-0a0b0c0d0e0f",
        time: "2026-12-14T01:02:03.000Z",
        author: agent,
        action: "complete",
        text: "直した。"
      })

      expect(replied).toStrictEqual({ open: 0, guid, reply })
      expect(names).toStrictEqual([RESULT])
      expect(run.findings).toStrictEqual([{ ...sampleRun.findings[0], replies: [reply] }])
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("状態を変えない返信は、指摘の状態を変えない", () =>
    Effect.gen(function* () {
      const replied = yield* replyToFinding({ resultFile: RESULT, guid, author: agent, action: "comment", text: "見た。" })
      const { run } = yield* writtenRun

      expect(replied.open).toBe(1)
      expect(run.findings[0]?.replies).toStrictEqual([replied.reply])
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("文の無い返信と理由の無い予定なしとしてのクローズは、文を求め、結果ファイルを変えない", () =>
    Effect.gen(function* () {
      const person = { name: "tanaka", kind: "person" as const }

      const errors = yield* Effect.all([
        Effect.flip(replyToFinding({ resultFile: RESULT, guid, author: person, action: "comment", text: " " })),
        Effect.flip(replyToFinding({ resultFile: RESULT, guid, author: person, action: "dismiss", text: "" }))
      ])

      const files = yield* (yield* TestFiles).read

      expect(errors).toStrictEqual([new MissingReplyText({ notPlanned: false }), new MissingReplyText({ notPlanned: true })])
      expect(new TextDecoder().decode(files.get(RESULT))).toBe(renderSarif(sampleRun))
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("書けない返信は理由を返し、結果ファイルを変えない", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        replyToFinding({ resultFile: RESULT, guid: findingGuid(9), author: agent, action: "comment", text: "x" })
      )

      const files = yield* (yield* TestFiles).read

      expect(error).toStrictEqual(
        new ReplyRejected({ file: RESULT, detail: `guid: 結果ファイルにこの指摘がありません(${findingGuid(9)})` })
      )
      expect(new TextDecoder().decode(files.get(RESULT))).toBe(renderSarif(sampleRun))
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )
})

describe("readResultText", () => {
  it.effect("結果ファイルの文をそのまま返す", () =>
    Effect.gen(function* () {
      expect(yield* readResultText(RESULT)).toBe(renderSarif(sampleRun))
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("UTF-8として読めない結果ファイルは、理由を返す", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(readResultText(RESULT))).toStrictEqual(
        new InvalidResultFile({ file: RESULT, detail: "UTF-8として読めないバイト列があります" })
      )
    }).pipe(Effect.provide(testLayer({ files: { [RESULT]: new Uint8Array([0x7b, 0x82, 0xa0]) } })))
  )
})

describe("importReplies", () => {
  const reply = replyFrom({
    id: "00000103-0000-4000-8000-000000000000",
    time: "2026-12-14T01:02:03.000Z",
    author: { name: "tanaka", kind: "person" },
    action: "dismiss",
    text: "対象外。"
  })

  const [finding] = sampleRun.findings
  assert(finding !== undefined)
  const answered = renderSarif({ ...sampleRun, findings: [{ ...finding, replies: [reply] }] })

  it.effect("同じ実行の結果ファイルから返信を取り込み、足した数と対応を求める数を返す", () =>
    Effect.gen(function* () {
      const imported = yield* importReplies(RESULT, answered)
      const { run, names } = yield* writtenRun

      expect(imported).toStrictEqual({ added: 1, open: 0 })
      expect(names).toStrictEqual([RESULT])
      expect(run.findings.map((written) => written.replies)).toStrictEqual([[reply]])
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("取り込み済みの返信は足さない", () =>
    Effect.gen(function* () {
      expect(yield* importReplies(RESULT, answered)).toStrictEqual({ added: 0, open: 0 })
    }).pipe(Effect.provide(layer(answered)))
  )

  it.effect("指摘の違う結果ファイルは理由を返し、手元の結果ファイルを変えない", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(importReplies(RESULT, renderSarif({ ...sampleRun, findings: [] })))
      const files = yield* (yield* TestFiles).read

      expect(error).toStrictEqual(
        new ImportRejected({
          file: RESULT,
          detail: "取り込む結果ファイル: 返信と状態のほかに、指摘、位置、文、スナップショットのどれかが手元の結果ファイルと違います"
        })
      )
      expect(new TextDecoder().decode(files.get(RESULT))).toBe(renderSarif(sampleRun))
    }).pipe(Effect.provide(layer(renderSarif(sampleRun))))
  )

  it.effect("手元の結果ファイルが読めなければ、理由を返す", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(importReplies(RESULT, answered))).toBeInstanceOf(InvalidResultFile)
    }).pipe(Effect.provide(layer("{")))
  )
})
