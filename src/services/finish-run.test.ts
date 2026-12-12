import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { parseSarif } from "../core/parse-run.ts"
import { TestFiles, testLayer, type TestOptions } from "../layers/test/index.ts"
import { beginRun, type BeginOptions } from "./begin-run.ts"
import { finishRun } from "./finish-run.ts"
import { FileStore } from "./ports.ts"
import { InvalidFindings, InvalidManifest, MissingFindings } from "./errors.ts"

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

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

interface FindingsFile {
  readonly criterion: string
  readonly findings: ReadonlyArray<Readonly<Record<string, string | number>>>
}

const review = (begin: Partial<BeginOptions>, findings: Readonly<Record<string, FindingsFile | string>>, partial = false) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START)
    const started = yield* beginRun(options(begin))
    yield* TestClock.adjust("8 minutes")

    for (const [path, content] of Object.entries(findings)) {
      yield* writeFile(`${started.runDirectory}/${path}`, JSON.stringify(content))
    }

    const finished = yield* Effect.exit(finishRun({ runDirectory: started.runDirectory, partial }))

    return { started, finished, files: yield* (yield* TestFiles).read }
  })

const writeFile = (path: string, content: string) =>
  Effect.gen(function* () {
    yield* (yield* FileStore).write(path, new TextEncoder().encode(content))
  })

describe("finishRun", () => {
  it.effect("指摘をSARIFにまとめ、指摘の無いスナップショットと作業状態を消す", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(
        {},
        {
          ".work/findings/naming.json": {
            criterion: "naming",
            findings: [{ file: "src/app/main.c", startLine: 1, startColumn: 5, endColumn: 9, message: "tmp2" }]
          },
          ".work/findings/security__input.json": { criterion: "security/input", findings: [] }
        }
      )

      expect(finished).toStrictEqual(Exit.succeed({ runDirectory: RUN, successful: true, findings: 1, missing: [] }))
      expect([...files.keys()].filter((path) => path.startsWith(RUN)).toSorted()).toStrictEqual([
        `${RUN}/criteria/naming.md`,
        `${RUN}/criteria/security/input.md`,
        `${RUN}/results.sarif`,
        `${RUN}/snapshot/src/app/main.c`
      ])
      const parsed = parseSarif(text(files, `${RUN}/results.sarif`) ?? "")
      expect(parsed.ok && parsed.run).toMatchObject({
        kind: "folder",
        successful: true,
        startTime: "2026-12-11T08:13:00.000Z",
        endTime: "2026-12-11T08:21:00.000Z",
        findings: [
          {
            guid: "02030405-0607-4809-8a0b-0c0d0e0f1011",
            criterionId: "naming",
            artifactIndex: 1,
            region: { startLine: 1, startColumn: 5, endColumn: 9 }
          }
        ]
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRun の指摘ファイルの検証", () => {
  it.effect("指摘ファイルの誤りを全部挙げ、何も書かない", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(
        {},
        {
          ".work/findings/naming.json": { criterion: "naming", findings: [{ file: "x.c", startLine: 1, message: "m" }] },
          ".work/findings/security__input.json": "broken"
        }
      )

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            ".work/findings/naming.json: findings[0].file: レビュー対象のファイルではありません(x.c)",
            ".work/findings/security__input.json: .work/findings/security__input.json: オブジェクトではありません"
          ],
          missing: []
        })
      )
      expect(files.has(`${RUN}/results.sarif`)).toBe(false)
      expect(files.has(`${RUN}/.work/manifest.json`)).toBe(true)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("指摘ファイルの誤りと、指摘ファイルの無い観点を一度に挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review({}, { ".work/findings/naming.json": "broken" })
      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [".work/findings/naming.json: .work/findings/naming.json: オブジェクトではありません"],
          missing: ["security/input"]
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("partialなら、指摘ファイルの誤りだけを挙げ、無い観点は挙げない", () =>
    Effect.gen(function* () {
      const { finished } = yield* review({}, { ".work/findings/naming.json": "broken" }, true)
      expect(failureOf(finished)).toBeInstanceOf(InvalidFindings)
      expect(failureOf(finished)).toMatchObject({ missing: [] })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("指摘ファイルの無い観点があれば止め、partialなら未完了として保存する", () =>
    Effect.gen(function* () {
      const findings = { ".work/findings/naming.json": { criterion: "naming", findings: [] } }
      const stopped = yield* review({}, findings)
      expect(failureOf(stopped.finished)).toStrictEqual(new MissingFindings({ criteria: ["security/input"] }))
      const saved = yield* finishRun({ runDirectory: RUN, partial: true })
      expect(saved).toStrictEqual({ runDirectory: RUN, successful: false, findings: 0, missing: ["security/input"] })
      const files = yield* (yield* TestFiles).read
      const parsed = parseSarif(text(files, `${RUN}/results.sarif`) ?? "")
      expect(parsed.ok && parsed.run.successful).toBe(false)
      expect(parsed.ok && parsed.run.criteria.map((criterion) => [criterion.id, criterion.completed])).toStrictEqual([
        ["naming", true],
        ["security/input", false]
      ])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRun の差分と失敗", () => {
  it.effect("差分では、片側に指摘があれば両側のスナップショットを残す", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(
        { kind: "diff", targets: ["v1", "v2"] },
        {
          ".work/findings/naming.json": { criterion: "naming", findings: [{ file: "mod.c", side: "after", startLine: 1, message: "m" }] },
          ".work/findings/security__input.json": { criterion: "security/input", findings: [] }
        }
      )

      expect(Exit.isSuccess(finished)).toBe(true)
      expect([...files.keys()].filter((path) => path.startsWith(`${RUN}/snapshot`)).toSorted()).toStrictEqual([
        `${RUN}/snapshot/after/mod.c`,
        `${RUN}/snapshot/before/mod.c`
      ])
      const parsed = parseSarif(text(files, `${RUN}/results.sarif`) ?? "")
      expect(parsed.ok && parsed.run.kind === "diff" && parsed.run.diff.pairs).toStrictEqual([
        { path: "add.c", status: "added", before: null, after: 0 },
        { path: "del.c", status: "deleted", before: 1, after: null },
        { path: "mod.c", status: "modified", before: 2, after: 3 }
      ])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("作業状態が無い実行ディレクトリは拒む", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(finishRun({ runDirectory: ".review-history/none", partial: false }))
      expect(failureOf(exit)).toBeInstanceOf(InvalidManifest)
      expect(failureOf(exit)).toMatchObject({ runDirectory: ".review-history/none" })
      yield* writeFile(".review-history/bad/.work/manifest.json", "{}")
      const bad = yield* Effect.exit(finishRun({ runDirectory: ".review-history/bad", partial: false }))
      expect(failureOf(bad)).toBeInstanceOf(InvalidManifest)
      expect(failureOf(bad)).toMatchObject({ detail: "tool: オブジェクトではありません" })
      const outside = yield* Effect.exit(finishRun({ runDirectory: "../elsewhere", partial: false }))
      expect(failureOf(outside)).toBeInstanceOf(InvalidManifest)
      expect(failureOf(outside)).toMatchObject({ runDirectory: "../elsewhere" })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})
