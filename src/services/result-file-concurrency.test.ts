import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { replyText } from "../core/finding-response.ts"
import { inTemporaryStore } from "../layers/node/temporary-store.ts"
import { findingGuid, sampleSarif } from "../layers/test/runs.ts"
import { FileStore } from "./ports.ts"
import { importReplies, loadRun, readResultText, replyToFinding } from "./result-file.ts"

const FOLDER = ".review-history"
const NAME = "20261213-073503-e688.reviewdesk.sarif"
const RESULT = `${FOLDER}/${NAME}`
const OTHER = `${FOLDER}/20261213-073503-0000.reviewdesk.sarif`
const REPLIES = 12
const READERS = 12
const IMPORTED = 5
const guid = findingGuid(0)
const agent = { name: "Copilot", kind: "agent" as const }

const seed = (file: string) =>
  Effect.gen(function* () {
    yield* (yield* FileStore).replace(file, new TextEncoder().encode(sampleSarif))
  })

const textOf = (at: number): string => `返信${at}`

const reply = (file: string, at: number) => replyToFinding({ resultFile: file, guid, author: agent, action: "comment", text: textOf(at) })

const replyTexts = (file: string) =>
  Effect.gen(function* () {
    const loaded = yield* loadRun(file)

    return loaded.findings.flatMap((finding) => finding.replies.map((one) => replyText(one)))
  })

const folderNames = Effect.gen(function* () {
  return (yield* (yield* FileStore).list(FOLDER)).map((entry) => entry.name)
})

const submitted = Array.from({ length: REPLIES }, (_, at) => textOf(at))

describe("結果ファイルへの返信の連続と並行", () => {
  it("返信を1つずつ続けると、全ての返信が残る", async () => {
    const texts = await inTemporaryStore(
      Effect.gen(function* () {
        yield* seed(RESULT)

        for (const at of submitted.keys()) {
          yield* reply(RESULT, at)
        }

        return yield* replyTexts(RESULT)
      })
    )

    expect(texts.toSorted()).toStrictEqual(submitted.toSorted())
  })

  it("返信と読み込みが並行しても、全ての読み込みが結果ファイルとして読め、書いた返信が全て重複なく残る", async () => {
    const { reads, texts } = await inTemporaryStore(
      Effect.gen(function* () {
        yield* seed(RESULT)

        const writes = Effect.forEach(submitted, (_, at) => reply(RESULT, at), { concurrency: "unbounded" })
        const readers = Effect.forEach(Array.from({ length: READERS }), () => replyTexts(RESULT), { concurrency: "unbounded" })
        const [, loaded] = yield* Effect.all([writes, readers], { concurrency: "unbounded" })

        return { reads: loaded, texts: yield* replyTexts(RESULT) }
      })
    )

    expect(reads).toHaveLength(READERS)

    for (const read of [...reads, texts]) {
      expect(new Set(read).size).toBe(read.length)
      expect(submitted).toEqual(expect.arrayContaining(read))
    }

    expect(texts.toSorted()).toStrictEqual(submitted.toSorted())
  })

  it("返信の置き換えが並行しても、履歴フォルダには結果ファイルだけが残り、一時ファイルは残らない", async () => {
    const names = await inTemporaryStore(
      Effect.gen(function* () {
        yield* seed(RESULT)
        yield* Effect.forEach(submitted, (_, at) => reply(RESULT, at), { concurrency: "unbounded" })

        return yield* folderNames
      })
    )

    expect(names).toStrictEqual([NAME])
  })

  it("同じ返信の取り込みが重なっても、取り込む返信が全て1回ずつ残り、結果ファイルは壊れない", async () => {
    const { added, texts, names } = await inTemporaryStore(
      Effect.gen(function* () {
        yield* seed(RESULT)
        yield* seed(OTHER)

        for (const at of Array.from({ length: IMPORTED }, (_, index) => index)) {
          yield* reply(OTHER, at)
        }

        const incoming = yield* readResultText(OTHER)
        const imports = Effect.forEach(Array.from({ length: 3 }), () => importReplies(RESULT, incoming), { concurrency: "unbounded" })
        const loads = Effect.forEach(Array.from({ length: 3 }), () => loadRun(RESULT), { concurrency: "unbounded" })
        const [results] = yield* Effect.all([imports, loads], { concurrency: "unbounded" })

        return { added: results.map((one) => one.added), texts: yield* replyTexts(RESULT), names: yield* folderNames }
      })
    )

    expect(added.toSorted((left, right) => left - right)).toStrictEqual([0, 0, IMPORTED])
    expect(texts.toSorted()).toStrictEqual(submitted.slice(0, IMPORTED).toSorted())
    expect(names).toHaveLength(2)
    expect(names.filter((name) => name.endsWith(".tmp"))).toStrictEqual([])
  })
})
