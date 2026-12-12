import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { TestFiles, testLayer, type TestOptions } from "../layers/test/index.ts"
import { beginRun, type BeginOptions } from "./begin-run.ts"
import { FileAccessFailed, InvalidCriteria, InvalidTarget, NoCriteria, UnknownEncoding, UnsupportedEncoding } from "./errors.ts"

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
  "src/.svn/entries.c": "skip",
  "src/.hg/store.c": "skip",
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
      expect(result.skipped).toStrictEqual([{ path: "src/app/logo.png", reason: "binary" }])
      expect(text(files, `${RUN}/snapshot/src/app/main.c`)).toBe("int tmp2;\n")
      expect(text(files, `${RUN}/criteria/security/input.md`)).toBe("# 入力検証\n")
      expect(text(files, `${RUN}/.work/manifest.json`)).toContain('"runId": "20261211T081300Z-0001"')
      expect([...files.keys()].some((path) => path.includes("node_modules") && path.startsWith(RUN))).toBe(false)
      expect((yield* (yield* TestFiles).state).directories.has(`${RUN}/.work/findings`)).toBe(true)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("ワークスペース全体(.)をレビューする時は、履歴フォルダと観点フォルダを対象から外す", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({ targets: ["."], encoding: "shift_jis" }))
      const paths = result.manifest.files.map((file) => file.path)
      expect(result.manifest.targets).toStrictEqual(["."])
      expect(paths).toContain("src/app/main.c")
      expect(paths.some((path) => path.startsWith(".review-history") || path.startsWith("review-criteria"))).toBe(false)
      expect(result.manifest.files.every((file) => file.snapshot === `snapshot/${file.path}`)).toBe(true)
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, ".review-history/20261210T000000Z-0000/snapshot/x.c": "old\n" } })))
  )

  it.effect("同じファイルを2回指定しても、1つとして扱う", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({ kind: "file", targets: ["src/app/main.c", "./src/app/main.c"] }))
      const files = yield* (yield* TestFiles).read
      expect(result.manifest.files).toStrictEqual([{ path: "src/app/main.c", snapshot: "snapshot/src/app/main.c", encoding: "utf-8" }])
      expect(result.manifest.targets).toStrictEqual(["src/app/main.c"])
      expect(text(files, `${RUN}/snapshot/src/app/main.c`)).toBe("int tmp2;\n")
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("beginRun の対象の選び方", () => {
  it.effect("通常のファイルでないもの(リンクなど)と、名前に\\を含むファイルは、理由を付けて外す", () =>
    Effect.gen(function* () {
      const result = yield* beginRun(options({}))
      expect(result.skipped).toStrictEqual([
        { path: "src/app/a\\b.c", reason: "unsupported" },
        { path: "src/app/logo.png", reason: "binary" },
        { path: "src/app/z-link", reason: "unsupported" }
      ])
      expect(result.manifest.files.map((file) => file.path)).toStrictEqual(["src/app/clean.c", "src/app/main.c"])
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, "src/app/a\\b.c": "x\n" }, others: ["src/app/z-link"] })))
  )
})

describe("beginRun の実行IDと観点の場所", () => {
  it.effect("同じ秒の実行IDが既にあれば、別の乱数で作り直す", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({}))
      expect(result.runDirectory).toBe(".review-history/20261211T081300Z-0203")
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, [`${RUN}/results.sarif`]: "{}" } })))
  )

  it.effect("実行IDを何度作り直しても空きが無ければ、あきらめて失敗する", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const failed = yield* Effect.exit(beginRun(options({})))
      expect(failureOf(failed)).toBeInstanceOf(FileAccessFailed)
      expect(failureOf(failed)).toMatchObject({ path: ".review-history" })
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, [`${RUN}/results.sarif`]: "{}" }, entropy: [0, 1] })))
  )

  it.effect("履歴フォルダが観点フォルダの中にあっても、過去の実行の観点のコピーを観点にしない", () =>
    Effect.gen(function* () {
      const result = yield* beginRun(options({ historyFolder: "review-criteria/history" }))
      expect(result.manifest.criteria.map((criterion) => criterion.id)).toStrictEqual(["naming", "security/input"])
    }).pipe(
      Effect.provide(testLayer({ files: { ...workspace, "review-criteria/history/20261210T000000Z-0000/criteria/old.md": "# 古い\n" } }))
    )
  )

  it.effect("差分では、違うファイルだけを変更前と変更後に分けて写す", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const result = yield* beginRun(options({ kind: "diff", targets: ["v1", "v2"] }))

      const manifest = result.manifest
      expect(manifest.kind === "diff" && manifest.diff).toStrictEqual({
        before: "v1",
        after: "v2",
        pairs: [
          { path: "add.c", status: "added", before: null, after: 0 },
          { path: "del.c", status: "deleted", before: 1, after: null },
          { path: "mod.c", status: "modified", before: 2, after: 3 }
        ]
      })
      expect(manifest.kind === "diff" && manifest.files.map((file) => [file.path, file.side, file.snapshot])).toStrictEqual([
        ["add.c", "after", "snapshot/after/add.c"],
        ["del.c", "before", "snapshot/before/del.c"],
        ["mod.c", "before", "snapshot/before/mod.c"],
        ["mod.c", "after", "snapshot/after/mod.c"]
      ])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("差分でどちらかの側がバイナリのファイルは、対ごと外す", () =>
    Effect.gen(function* () {
      const binary = new Uint8Array([0x89, 0, 2])

      const result = yield* beginRun(options({ kind: "diff", targets: ["v1", "v2"] })).pipe(
        Effect.provide(
          testLayer({
            files: {
              ...workspace,
              "v1/i.png": new Uint8Array([0x89, 0, 1]),
              "v2/i.png": binary,
              "v1/half.dat": "text\n",
              "v2/half.dat": binary
            }
          })
        )
      )

      const manifest = result.manifest
      expect(manifest.kind === "diff" && manifest.diff.pairs.map((pair) => pair.path)).toStrictEqual(["add.c", "del.c", "mod.c"])
      expect(result.manifest.files.some((file) => file.path === "i.png" || file.path === "half.dat")).toBe(false)
      expect(result.skipped).toStrictEqual([
        { path: "v1/i.png", reason: "binary" },
        { path: "v2/half.dat", reason: "binary" },
        { path: "v2/i.png", reason: "binary" }
      ])
    })
  )
})

describe("beginRun の失敗", () => {
  it.effect("UTF-8でないファイルは、文字コードの指定を求める", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.exit(beginRun(options({ kind: "file", targets: ["sjis/a.c"] })))
      expect(failureOf(failed)).toStrictEqual(new UnknownEncoding({ paths: ["sjis/a.c"] }))

      const result = yield* beginRun(options({ kind: "file", targets: ["sjis/a.c", "src/app/main.c"], encoding: "shift_jis" }))
      expect(result.manifest.files.map((file) => file.encoding)).toStrictEqual(["shift_jis", "utf-8"])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("知らない文字コードの指定は、UTF-8のファイルしか無くても受け付けない", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.exit(beginRun(options({ kind: "file", targets: ["src/app/main.c"], encoding: "no-such" })))
      expect(failureOf(failed)).toStrictEqual(new UnsupportedEncoding({ encoding: "no-such" }))
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("指定の文字コードでも誤り無く読めないファイルは、その文字コードとともに挙げる", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.exit(beginRun(options({ kind: "file", targets: ["sjis/a.c", "bad/b.c"], encoding: "shift_jis" })))
      expect(failureOf(failed)).toBeInstanceOf(UnknownEncoding)
      expect(failureOf(failed)).toMatchObject({ paths: ["bad/b.c"], encoding: "shift_jis" })
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, "bad/b.c": new Uint8Array([0xff, 0xff, 0x0a]) } })))
  )
})

describe("beginRun の観点とパスの検証", () => {
  it.effect("指摘ファイルの名前が重なる観点と、UTF-8でない観点を拒む", () =>
    Effect.gen(function* () {
      const conflict = yield* Effect.exit(beginRun(options({ criteriaFolder: "dup" })))
      expect(failureOf(conflict)).toStrictEqual(new InvalidCriteria({ reason: "conflict", paths: ["dup/a/b", "dup/a__b"] }))
      const notUtf8 = yield* Effect.exit(beginRun(options({ criteriaFolder: "sjis-criteria" })))
      expect(failureOf(notUtf8)).toStrictEqual(new InvalidCriteria({ reason: "notUtf8", paths: ["sjis-criteria/a.md"] }))
    }).pipe(
      Effect.provide(
        testLayer({
          files: {
            ...workspace,
            "dup/a/b.md": "# 1\n",
            "dup/a__b.md": "# 2\n",
            "sjis-criteria/a.md": new Uint8Array([0x82, 0xa0, 0x0a])
          }
        })
      )
    )
  )

  it.effect.each<Partial<BeginOptions>>([
    { kind: "file", targets: ["../x/a.c"] },
    { kind: "file", targets: ["/abs/a.c"] },
    { kind: "folder", targets: ["../x"] },
    { kind: "diff", targets: ["v1", "../v2"] },
    { kind: "diff", targets: ["v1", "./v1"] },
    { historyFolder: "../history" },
    { historyFolder: "." },
    { criteriaFolder: "/criteria" }
  ])("ワークスペースの外を指すパスや、同じフォルダどうしの差分を受け付けない(%j)", (overrides) =>
    Effect.gen(function* () {
      const failed = yield* Effect.exit(beginRun(options(overrides)))
      expect(failureOf(failed)).toBeInstanceOf(InvalidTarget)
      expect([...(yield* (yield* TestFiles).read).keys()].some((path) => path.startsWith(".review-history") || path.startsWith("x/"))).toBe(
        false
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("ワークスペースの外を指したオプションの名前と、観点の無いフォルダを、失敗に入れる", () =>
    Effect.gen(function* () {
      const failures = yield* Effect.forEach(
        [options({ historyFolder: "../history" }), options({ criteriaFolder: "/criteria" }), options({ criteriaFolder: "src" })],
        (input) => Effect.exit(beginRun(input)).pipe(Effect.map(failureOf))
      )

      expect(failures).toStrictEqual([expect.any(InvalidTarget), expect.any(InvalidTarget), new NoCriteria({ folder: "src" })])
      const details = failures.map((failure) => (failure !== undefined && "detail" in failure ? failure.detail : ""))
      expect(details[0]).toContain("--history")
      expect(details[1]).toContain("--criteria")
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("無いフォルダや無いファイルは、空のフォルダとして扱わずに名前を挙げて拒む", () =>
    Effect.gen(function* () {
      const cases = [
        options({ kind: "diff", targets: ["nope", "v2"] }),
        options({ targets: ["nope"] }),
        options({ kind: "file", targets: ["nope.c"] })
      ]

      const details = yield* Effect.forEach(cases, (input) => Effect.exit(beginRun(input)).pipe(Effect.map(failureOf)))
      expect(details).toStrictEqual([
        new InvalidTarget({ detail: "nopeがありません" }),
        new InvalidTarget({ detail: "nopeがありません" }),
        new InvalidTarget({ detail: "nope.cがありません" })
      ])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

const runOf = (attempt: number): string =>
  `.review-history/20261211T081300Z-${(2 * attempt * 256 + 2 * attempt + 1).toString(16).padStart(4, "0")}`

const occupied = (count: number): TestOptions["files"] =>
  Object.fromEntries(Array.from({ length: count }, (_, attempt) => [`${runOf(attempt)}/results.sarif`, "{}"]))

describe("beginRun の実行IDの作り直し", () => {
  it.effect("実行IDは16回まで作り直し、16回とも埋まっていればあきらめる", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)
      const lastTry = yield* beginRun(options({})).pipe(Effect.provide(testLayer({ files: { ...workspace, ...occupied(15) } })))
      expect(lastTry.runDirectory).toBe(runOf(15))
      const failed = yield* Effect.exit(beginRun(options({})).pipe(Effect.provide(testLayer({ files: { ...workspace, ...occupied(16) } }))))
      expect(failureOf(failed)).toBeInstanceOf(FileAccessFailed)
      expect(failureOf(failed)).toMatchObject({ detail: "新しい実行ディレクトリの名前を決められませんでした" })
    })
  )
})

describe("beginRun の対象の数と種類", () => {
  it.effect("観点が無い、または対象が種類に合わなければ始めない", () =>
    Effect.gen(function* () {
      const cases = [
        options({ criteriaFolder: "none" }),
        options({ targets: ["src", "v1"] }),
        options({ targets: [] }),
        options({ kind: "file", targets: [] }),
        options({ kind: "diff", targets: ["v1"] }),
        options({ kind: "diff", targets: ["v1", "./v1/"] }),
        options({ targets: ["empty"] })
      ]

      const failures = yield* Effect.forEach(cases, (input) =>
        Effect.exit(beginRun(input)).pipe(
          Effect.map((exit) => {
            const failure = failureOf(exit)

            return failure === undefined ? undefined : [failure._tag, "detail" in failure ? failure.detail : undefined]
          })
        )
      )

      expect(failures).toStrictEqual([
        ["NoCriteria", undefined],
        ["InvalidTarget", "フォルダのレビューでは、フォルダを1つだけ指定してください"],
        ["InvalidTarget", "フォルダのレビューでは、フォルダを1つだけ指定してください"],
        ["InvalidTarget", "レビューするファイルを1つ以上指定してください"],
        ["InvalidTarget", "差分のレビューでは、変更前と変更後のフォルダを順に指定してください"],
        ["InvalidTarget", "変更前と変更後に同じフォルダが指定されています"],
        ["InvalidTarget", "レビューできるテキストファイルがありません"]
      ])
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, "empty/logo.png": new Uint8Array([0]) } })))
  )
})
