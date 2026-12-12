import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { TestFiles, testLayer, type TestOptions } from "../layers/test/index.ts"
import { beginRun, type BeginOptions } from "./begin-run.ts"
import { FileAccessFailed, InvalidCriteria, InvalidTarget, NoCriteria } from "./errors.ts"

const START = Date.UTC(2026, 11, 11, 8, 13, 0)
const RUN_ID = "20261211T081300Z-0001"
const WORK = "/tmp/swarm-review-1"

const workspace: TestOptions["files"] = {
  "review-criteria/naming.md": "# 命名規則\n",
  "review-criteria/security/input.md": "# 入力検証\n",
  "review-criteria/notes.txt": "観点ではない",
  "src/app/main.c": "int tmp2;\n",
  "src/app/clean.c": "int ok;\n",
  "lib/a.c": "int a;\n"
}

const options = (overrides: Partial<BeginOptions>): BeginOptions => ({
  subject: { kind: "paths", targets: ["src"] },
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

describe("beginRun", () => {
  it.effect("一時フォルダに観点を写し、作業状態を置く。履歴フォルダには何も書かない", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({}))
      const files = yield* (yield* TestFiles).read

      expect(result.workDirectory).toBe(WORK)
      expect(result.manifest).toStrictEqual({
        runId: RUN_ID,
        startTime: "2026-12-11T08:13:00.000Z",
        historyFolder: ".review-history",
        tool: { name: "swarm-review", version: "0.1.0" },
        criteria: [
          { id: "naming", name: "命名規則", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl" },
          { id: "security/input", name: "入力検証", snapshot: "criteria/security/input.md", findings: "findings/security__input.jsonl" }
        ],
        kind: "paths",
        targets: [{ path: "src", directory: true }]
      })
      expect(text(files, `${WORK}/criteria/security/input.md`)).toBe("# 入力検証\n")
      expect(text(files, `${WORK}/manifest.json`)).toContain(`"runId": "${RUN_ID}"`)
      expect([...files.keys()].some((path) => path.startsWith(".review-history"))).toBe(false)
      expect((yield* (yield* TestFiles).state).directories.has(`${WORK}/findings`)).toBe(true)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("ファイルとフォルダを混ぜて指定でき、同じものと他の対象の中にあるものは1つにまとめ、パスの順に並べる", () =>
    Effect.gen(function* () {
      const result = yield* beginRun(
        options({ subject: { kind: "paths", targets: ["src/app/main.c", "./src/app/main.c", "src", "lib/a.c"] } })
      )

      expect(result.manifest).toMatchObject({
        kind: "paths",
        targets: [
          { path: "lib/a.c", directory: false },
          { path: "src", directory: true }
        ]
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("ワークスペース全体を対象に含めれば、他の対象はそれにまとめる", () =>
    Effect.gen(function* () {
      const result = yield* beginRun(options({ subject: { kind: "paths", targets: ["src", "."] } }))

      expect(result.manifest).toMatchObject({ kind: "paths", targets: [{ path: "", directory: true }] })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("差分では、比べる状態を決めずに作業フォルダを作る", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({ subject: { kind: "diff" } }))
      expect(result.manifest).toMatchObject({ kind: "diff" })
      expect("targets" in result.manifest).toBe(false)
      expect((yield* (yield* TestFiles).state).directories.has(`${WORK}/findings`)).toBe(true)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("beginRun の実行ID", () => {
  it.effect("同じ秒の実行IDが既にあれば、別の乱数で作り直す", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({}))
      expect(result.manifest.runId).toBe("20261211T081300Z-0203")
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, [`.review-history/${RUN_ID}.sarif`]: "{}" } })))
  )

  it.effect("実行IDを何度作り直しても空きが無ければ、あきらめて失敗する", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const failed = yield* Effect.exit(beginRun(options({})))
      expect(failureOf(failed)).toBeInstanceOf(FileAccessFailed)
      expect(failureOf(failed)).toMatchObject({ path: ".review-history" })
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, [`.review-history/${RUN_ID}.sarif`]: "{}" }, entropy: [0, 1] })))
  )
})

describe("beginRun の観点とパスの検証", () => {
  it.effect("通常のファイルでないもの(リンクなど)と、名前に\\を含むファイルを、観点にしない", () =>
    Effect.gen(function* () {
      const result = yield* beginRun(options({}))
      expect(result.manifest.criteria.map((criterion) => criterion.id)).toStrictEqual(["naming", "security/input"])
    }).pipe(
      Effect.provide(testLayer({ files: { ...workspace, "review-criteria/a\\b.md": "# 名前\n" }, others: ["review-criteria/link.md"] }))
    )
  )

  it.effect("指摘ファイルの名前が重なる観点を拒む", () =>
    Effect.gen(function* () {
      const conflict = yield* Effect.exit(beginRun(options({ criteriaFolder: "dup" })))
      expect(failureOf(conflict)).toStrictEqual(new InvalidCriteria({ paths: ["dup/a/b", "dup/a__b"] }))
    }).pipe(
      Effect.provide(
        testLayer({
          files: {
            ...workspace,
            "dup/a/b.md": "# 1\n",
            "dup/a__b.md": "# 2\n"
          }
        })
      )
    )
  )

  it.effect("ワークスペースの外を指す履歴フォルダと観点フォルダの名前と、観点の無いフォルダを、失敗に入れる", () =>
    Effect.gen(function* () {
      const failures = yield* Effect.forEach(
        [options({ historyFolder: "../history" }), options({ criteriaFolder: "/criteria" }), options({ criteriaFolder: "src" })],
        (input) => Effect.exit(beginRun(input)).pipe(Effect.map(failureOf))
      )

      expect(failures).toStrictEqual([expect.any(InvalidTarget), expect.any(InvalidTarget), new NoCriteria({ folder: "src" })])
      const details = failures.map((failure) => (failure !== undefined && "detail" in failure ? failure.detail : ""))
      expect(details[0]).toContain("--history")
      expect(details[1]).toContain("--criteria")
      expect([...(yield* (yield* TestFiles).read).keys()].some((path) => path.startsWith(".review-history"))).toBe(false)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("対象が無いか見つからなければ、名前を挙げて拒む", () =>
    Effect.gen(function* () {
      const cases = [
        options({ subject: { kind: "paths", targets: [] } }),
        options({ subject: { kind: "paths", targets: ["src", "nope", "nope.c"] } }),
        options({ subject: { kind: "paths", targets: ["src", "/abs/x", "../y"] } })
      ]

      const details = yield* Effect.forEach(cases, (input) => Effect.exit(beginRun(input)).pipe(Effect.map(failureOf)))
      expect(details).toStrictEqual([
        new InvalidTarget({ detail: "レビューするファイルかフォルダを1つ以上指定してください" }),
        new InvalidTarget({ detail: "見つかりません: nope, nope.c" }),
        new InvalidTarget({ detail: "ワークスペースの中を相対パスで指定してください: /abs/x, ../y" })
      ])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("観点が無ければ始めない", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.exit(beginRun(options({ criteriaFolder: "none" })))
      expect(failureOf(failed)).toStrictEqual(new NoCriteria({ folder: "none" }))
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

const runOf = (attempt: number): string => `20261211T081300Z-${(2 * attempt * 256 + 2 * attempt + 1).toString(16).padStart(4, "0")}`

const occupied = (count: number): TestOptions["files"] =>
  Object.fromEntries(Array.from({ length: count }, (_, attempt) => [`.review-history/${runOf(attempt)}.sarif`, "{}"]))

describe("beginRun の実行IDの作り直し", () => {
  it.effect("実行IDは16回まで作り直し、16回とも埋まっていればあきらめる", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const lastTry = yield* beginRun(options({})).pipe(Effect.provide(testLayer({ files: { ...workspace, ...occupied(15) } })))
      expect(lastTry.manifest.runId).toBe(runOf(15))
      const failed = yield* Effect.exit(beginRun(options({})).pipe(Effect.provide(testLayer({ files: { ...workspace, ...occupied(16) } }))))
      expect(failureOf(failed)).toBeInstanceOf(FileAccessFailed)
      expect(failureOf(failed)).toMatchObject({ detail: "新しい実行IDを決められませんでした" })
    })
  )
})
