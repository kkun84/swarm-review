import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { parseSarif } from "../core/parse-run.ts"
import { TestFiles, testLayer, type TestOptions } from "../layers/test/index.ts"
import { beginRun, type BeginSubject } from "./begin-run.ts"
import { finishRun, type FinishOptions } from "./finish-run.ts"
import { FileStore } from "./ports.ts"
import { InvalidFindings, InvalidManifest, MissingFindings, UnknownEncoding, UnsupportedEncoding } from "./errors.ts"

const START = Date.UTC(2026, 11, 11, 8, 13, 0)
const RUN = ".review-history/20261211T081300Z-0001"

const workspace: TestOptions["files"] = {
  "review-criteria/naming.md": "# 命名規則\n",
  "review-criteria/security/input.md": "# 入力検証\n",
  "src/app/main.c": "int tmp2;\n",
  "src/app/clean.c": "int ok;\n",
  "src/app/logo.png": new Uint8Array([0x89, 0x50, 0, 1]),
  "lib/util.c": "int util;\n",
  "base/mod.c": "old\n",
  "base/del.c": "gone\n",
  "base/old-name.c": "renamed\n",
  "base/same.c": "same\n",
  "v2/mod.c": "new\n",
  "v2/add.c": "added\n",
  "v2/new-name.c": "renamed!\n",
  "v2/same.c": "same\n",
  "sjis/a.c": new Uint8Array([0x82, 0xa0, 0x0a])
}

interface FindingsFile {
  readonly criterion: string
  readonly findings: ReadonlyArray<Readonly<Record<string, string | number>>>
}

interface DiffFile {
  readonly before: { readonly path: string; readonly label?: string }
  readonly after: { readonly path: string; readonly label?: string }
  readonly changes: ReadonlyArray<Readonly<Record<string, string>>>
}

type WorkFile = FindingsFile | DiffFile | string

const DIFF_SPEC: DiffFile = {
  before: { path: "base", label: "main (a1b2c3d)" },
  after: { path: "v2" },
  changes: [
    { status: "added", after: "add.c" },
    { status: "deleted", before: "del.c" },
    { status: "modified", before: "mod.c", after: "mod.c" },
    { status: "renamed", before: "old-name.c", after: "new-name.c" }
  ]
}

const text = (files: ReadonlyMap<string, Uint8Array>, path: string): string | undefined => {
  const bytes = files.get(path)

  return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
}

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

const writeFile = (path: string, content: string) =>
  Effect.gen(function* () {
    yield* (yield* FileStore).write(path, new TextEncoder().encode(content))
  })

const review = (
  subject: BeginSubject,
  work: Readonly<Record<string, WorkFile>>,
  finish: Partial<Omit<FinishOptions, "runDirectory">> = {}
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START)

    const started = yield* beginRun({
      subject,
      criteriaFolder: "review-criteria",
      historyFolder: ".review-history",
      tool: { name: "swarm-review", version: "0.1.0" }
    })

    yield* TestClock.adjust("8 minutes")

    for (const [path, content] of Object.entries(work)) {
      yield* writeFile(`${started.runDirectory}/${path}`, JSON.stringify(content))
    }

    const finished = yield* Effect.exit(finishRun({ runDirectory: started.runDirectory, partial: false, ...finish }))

    return { started, finished, files: yield* (yield* TestFiles).read }
  })

const PATHS: BeginSubject = { kind: "paths", targets: ["src"] }
const DIFF: BeginSubject = { kind: "diff" }
const NO_INPUT = { criterion: "security/input", findings: [] }

const snapshotsOf = (files: ReadonlyMap<string, Uint8Array>): ReadonlyArray<string> =>
  [...files.keys()].flatMap((path) => (path.startsWith(`${RUN}/snapshot/`) ? [path.slice(`${RUN}/`.length)] : [])).toSorted()

describe("finishRun", () => {
  it.effect("指摘をSARIFにまとめ、指摘の付いたファイルのスナップショットを取り、作業状態を消す", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(PATHS, {
        ".work/findings/naming.json": {
          criterion: "naming",
          findings: [
            { file: "src/app/main.c", startLine: 1, startColumn: 5, endColumn: 9, message: "tmp2" },
            { file: "lib/util.c", startLine: 1, message: "対象の外" }
          ]
        },
        ".work/findings/security__input.json": NO_INPUT
      })

      expect(finished).toStrictEqual(Exit.succeed({ runDirectory: RUN, successful: true, findings: 2, missing: [] }))
      expect([...files.keys()].filter((path) => path.startsWith(RUN)).toSorted()).toStrictEqual([
        `${RUN}/criteria/naming.md`,
        `${RUN}/criteria/security/input.md`,
        `${RUN}/results.sarif`,
        `${RUN}/snapshot/lib/util.c`,
        `${RUN}/snapshot/src/app/main.c`
      ])
      expect(text(files, `${RUN}/snapshot/src/app/main.c`)).toBe("int tmp2;\n")
      const parsed = parseSarif(text(files, `${RUN}/results.sarif`) ?? "")
      expect(parsed.ok && parsed.run).toMatchObject({
        kind: "paths",
        targets: ["src"],
        successful: true,
        startTime: "2026-12-11T08:13:00.000Z",
        endTime: "2026-12-11T08:21:00.000Z",
        artifacts: [
          { uri: "snapshot/lib/util.c", originalPath: "lib/util.c" },
          { uri: "snapshot/src/app/main.c", originalPath: "src/app/main.c" }
        ],
        findings: [
          {
            guid: "02030405-0607-4809-8a0b-0c0d0e0f1011",
            criterionId: "naming",
            artifactIndex: 1,
            region: { startLine: 1, startColumn: 5, endColumn: 9 }
          },
          { criterionId: "naming", artifactIndex: 0 }
        ]
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRun の指摘ファイルの検証", () => {
  it.effect("指摘ファイルの誤りを全部挙げ、何も書かない", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(PATHS, {
        ".work/findings/naming.json": { criterion: "naming", findings: [{ file: "/x.c", startLine: 1, message: "m" }] },
        ".work/findings/security__input.json": "broken"
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            ".work/findings/naming.json: findings[0].file: ファイルを相対パスで書いてください(/x.c)",
            ".work/findings/security__input.json: .work/findings/security__input.json: オブジェクトではありません"
          ],
          missing: []
        })
      )
      expect(files.has(`${RUN}/results.sarif`)).toBe(false)
      expect(files.has(`${RUN}/.work/manifest.json`)).toBe(true)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("無いファイルとバイナリのファイルへの指摘を、指摘の場所とともに挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(PATHS, {
        ".work/findings/naming.json": {
          criterion: "naming",
          findings: [
            { file: "nope.c", startLine: 1, message: "m" },
            { file: "src/app/logo.png", startLine: 1, message: "m" }
          ]
        },
        ".work/findings/security__input.json": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            ".work/findings/naming.json: findings[0]: ワークスペースのnope.cがありません(nope.c)",
            ".work/findings/naming.json: findings[1]: ワークスペースのsrc/app/logo.pngはバイナリなので、スナップショットを取れません"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("指摘ファイルの誤りと、指摘ファイルの無い観点を一度に挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(PATHS, { ".work/findings/naming.json": "broken" })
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
      const { finished } = yield* review(PATHS, { ".work/findings/naming.json": "broken" }, { partial: true })
      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({ errors: [".work/findings/naming.json: .work/findings/naming.json: オブジェクトではありません"], missing: [] })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("指摘ファイルの無い観点があれば止め、partialなら未完了として保存する", () =>
    Effect.gen(function* () {
      const stopped = yield* review(PATHS, { ".work/findings/naming.json": { criterion: "naming", findings: [] } })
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

describe("finishRun の文字コード", () => {
  it.effect("UTF-8でないファイルへの指摘は、文字コードの指定を求め、指定すればその文字コードで保存する", () =>
    Effect.gen(function* () {
      const work = {
        ".work/findings/naming.json": { criterion: "naming", findings: [{ file: "sjis/a.c", startLine: 1, message: "m" }] },
        ".work/findings/security__input.json": NO_INPUT
      }

      const { finished } = yield* review(PATHS, work)
      expect(failureOf(finished)).toStrictEqual(new UnknownEncoding({ paths: ["sjis/a.c"], encoding: undefined }))
      const saved = yield* finishRun({ runDirectory: RUN, partial: false, encoding: "shift_jis" })
      expect(saved.findings).toBe(1)
      const parsed = parseSarif(text(yield* (yield* TestFiles).read, `${RUN}/results.sarif`) ?? "")
      expect(parsed.ok && parsed.run.artifacts.map((artifact) => artifact.encoding)).toStrictEqual(["shift_jis"])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("知らない文字コードの指定を拒み、指定の文字コードでも読めないファイルはその文字コードとともに挙げる", () =>
    Effect.gen(function* () {
      const work = {
        ".work/findings/naming.json": { criterion: "naming", findings: [{ file: "bad/b.c", startLine: 1, message: "m" }] },
        ".work/findings/security__input.json": NO_INPUT
      }

      const unknown = yield* review(PATHS, work, { encoding: "no-such" })
      expect(failureOf(unknown.finished)).toStrictEqual(new UnsupportedEncoding({ encoding: "no-such" }))
      const undecodable = yield* Effect.exit(finishRun({ runDirectory: RUN, partial: false, encoding: "shift_jis" }))
      expect(failureOf(undecodable)).toStrictEqual(new UnknownEncoding({ paths: ["bad/b.c"], encoding: "shift_jis" }))
    }).pipe(Effect.provide(testLayer({ files: { ...workspace, "bad/b.c": new Uint8Array([0xff, 0xff, 0x0a]) } })))
  )
})

describe("finishRun の差分", () => {
  it.effect("指摘の付いた変更は両側のスナップショットを取り、変更していないファイルは片側だけ取る", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(DIFF, {
        ".work/diff.json": DIFF_SPEC,
        ".work/findings/naming.json": {
          criterion: "naming",
          findings: [
            { file: "new-name.c", startLine: 1, message: "名前を変えた後" },
            { file: "same.c", side: "before", startLine: 1, message: "変更していない" }
          ]
        },
        ".work/findings/security__input.json": NO_INPUT
      })

      expect(Exit.isSuccess(finished)).toBe(true)
      expect(snapshotsOf(files)).toStrictEqual(["snapshot/after/new-name.c", "snapshot/before/old-name.c", "snapshot/before/same.c"])
      expect(text(files, `${RUN}/snapshot/before/old-name.c`)).toBe("renamed\n")
      const parsed = parseSarif(text(files, `${RUN}/results.sarif`) ?? "")
      expect(parsed.ok && parsed.run).toMatchObject({
        kind: "diff",
        diff: {
          before: { path: "base", label: "main (a1b2c3d)" },
          after: { path: "v2" },
          pairs: [{ status: "renamed", before: 1, after: 0 }]
        },
        findings: [{ artifactIndex: 0 }, { artifactIndex: 2 }]
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("diff.jsonが無いか壊れていれば、指摘ファイルの誤りと一緒に挙げる", () =>
    Effect.gen(function* () {
      const missing = yield* review(DIFF, { ".work/findings/naming.json": "broken" })
      expect(failureOf(missing.finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            ".work/diff.json: ありません。比べる2つの状態と、変更の一覧を書いてください",
            ".work/findings/naming.json: .work/findings/naming.json: オブジェクトではありません"
          ],
          missing: ["security/input"]
        })
      )
      yield* writeFile(`${RUN}/.work/diff.json`, JSON.stringify({ ...DIFF_SPEC, changes: [{ status: "added", before: "x.c" }] }))
      const broken = yield* Effect.exit(finishRun({ runDirectory: RUN, partial: true }))
      expect(failureOf(broken)).toStrictEqual(
        new InvalidFindings({
          errors: [
            ".work/diff.json: changes[0]: addedにはafterだけを書きます",
            ".work/findings/naming.json: .work/findings/naming.json: オブジェクトではありません"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("変更の一覧のファイルが状態のフォルダに無ければ挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(DIFF, {
        ".work/diff.json": {
          ...DIFF_SPEC,
          changes: [
            { status: "modified", before: "mod.c", after: "gone.c" },
            { status: "deleted", before: "lost.c" }
          ]
        },
        ".work/findings/naming.json": { criterion: "naming", findings: [] },
        ".work/findings/security__input.json": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            ".work/diff.json: changes[0].after: 変更後の状態にありません(gone.c)",
            ".work/diff.json: changes[1].before: 変更前の状態にありません(lost.c)"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRun の作業状態", () => {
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
