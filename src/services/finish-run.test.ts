import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { parseSarif } from "../core/parse-run.ts"
import { TestFiles, testLayer, type TestOptions } from "../layers/test/index.ts"
import { beginRun, type BeginSubject } from "./begin-run.ts"
import { finishRun, type FinishOptions } from "./finish-run.ts"
import { FileStore } from "./ports.ts"
import { InvalidFindings, InvalidManifest, MissingFindings } from "./errors.ts"

const START = Date.UTC(2026, 11, 11, 8, 13, 0)
const RESULT = ".review-history/20261211T081300Z-0001.sarif"
const WORK = "/tmp/swarm-review-1"

const workspace: TestOptions["files"] = {
  "review-criteria/naming.md": "# 命名規則\n",
  "review-criteria/security/input.md": "# 入力検証\n",
  "src/app/main.c": "int tmp2;\n",
  "src/app/clean.c": "int ok;\n",
  "src/app/logo.png": new Uint8Array([0x89, 0x50, 0, 1]),
  "lib/util.c": "int util;\n",
  "v2/mod.c": "new\n",
  "v2/add.c": "added\n",
  "v2/new-name.c": "renamed!\n",
  "v2/same.c": "same\n"
}

type FindingsFile = ReadonlyArray<Readonly<Record<string, string | number>> | ReadonlyArray<never>>

interface DiffFile {
  readonly before: Readonly<Record<string, string>>
  readonly after: Readonly<Record<string, string>>
  readonly changes: ReadonlyArray<Readonly<Record<string, string>>>
}

const workspaceFiles: ReadonlySet<string> = new Set(Object.keys(workspace))

type WorkFile = FindingsFile | DiffFile

const beforeFiles = {
  "mod.c": "old\n",
  "del.c": "gone\n",
  "old-name.c": "renamed\n",
  "same.c": "same\n"
}

const BEFORE_REVISION = { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" }

const DIFF_SPEC: DiffFile = {
  before: { ...BEFORE_REVISION, label: "main (a1b2c3d)" },
  after: { workingTree: "v2" },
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

const render = (content: WorkFile): string =>
  Array.isArray(content) ? content.map((line) => `${JSON.stringify(line)}\n`).join("") : JSON.stringify(content)

const review = (
  subject: BeginSubject,
  work: Readonly<Record<string, WorkFile>>,
  finish: Partial<Omit<FinishOptions, "workDirectory">> = {}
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

    if (subject.kind === "diff") {
      for (const [path, content] of Object.entries(beforeFiles)) {
        yield* writeFile(`${started.workDirectory}/before/${path}`, content)
      }
    }

    for (const [path, content] of Object.entries(work)) {
      yield* writeFile(`${started.workDirectory}/${path}`, render(content))
    }

    const finished = yield* Effect.exit(finishRun({ workDirectory: started.workDirectory, partial: false, ...finish }))

    return { started, finished, files: yield* (yield* TestFiles).read }
  })

const PATHS: BeginSubject = { kind: "paths", targets: ["src"] }
const DIFF: BeginSubject = { kind: "diff" }
const NO_INPUT: FindingsFile = []

describe("finishRun", () => {
  it.effect("指摘をSARIFにまとめ、指摘の付いたファイルの中身を入れ、作業状態を消す", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(PATHS, {
        "findings/naming.jsonl": [
          { file: "src/app/main.c", startLine: 1, startColumn: 5, endColumn: 9, message: "tmp2" },
          { file: "lib/util.c", startLine: 1, message: "対象の外" }
        ],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(finished).toStrictEqual(Exit.succeed({ resultFile: RESULT, successful: true, findings: 2, missing: [] }))
      expect([...files.keys()].filter((path) => !workspaceFiles.has(path))).toStrictEqual([RESULT])
      const written = text(files, RESULT) ?? ""
      expect(written).toContain('"markdown": "```markdown\\n# 命名規則\\n\\n```"')
      const parsed = parseSarif(written)
      expect(parsed.ok && parsed.run).toMatchObject({
        kind: "paths",
        targets: [{ path: "src", directory: true }],
        successful: true,
        startTime: "2026-12-11T08:13:00.000Z",
        endTime: "2026-12-11T08:21:00.000Z",
        criteria: [
          { id: "naming", name: "命名規則", completed: true },
          { id: "security/input", name: "入力検証", completed: true }
        ],
        artifacts: [
          { side: undefined, path: "lib/util.c", contents: "int util;\n" },
          { side: undefined, path: "src/app/main.c", contents: "int tmp2;\n" }
        ],
        findings: [
          {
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
        "findings/naming.jsonl": [{ file: "/x.c", startLine: 1, message: "m" }],
        "findings/security__input.jsonl": [[]]
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "findings/naming.jsonl: 1行目.file: ファイルを相対パスで書いてください(/x.c)",
            "findings/security__input.jsonl: 1行目: オブジェクトではありません"
          ],
          missing: []
        })
      )
      expect(files.has(RESULT)).toBe(false)
      expect(files.has(`${WORK}/manifest.json`)).toBe(true)
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("無いファイルとバイナリのファイルへの指摘を、指摘の場所とともに挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(PATHS, {
        "findings/naming.jsonl": [
          { file: "nope.c", startLine: 1, message: "m" },
          { file: "src/app/logo.png", startLine: 1, message: "m" }
        ],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "findings/naming.jsonl: 1行目: ワークスペースのnope.cがありません(nope.c)",
            "findings/naming.jsonl: 2行目: ワークスペースのsrc/app/logo.pngはバイナリなので、スナップショットを取れません"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("指摘ファイルの誤りと、指摘ファイルの無い観点を一度に挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(PATHS, { "findings/naming.jsonl": [[]] })
      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: ["findings/naming.jsonl: 1行目: オブジェクトではありません"],
          missing: ["security/input"]
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("partialなら、指摘ファイルの誤りだけを挙げ、無い観点は挙げない", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(PATHS, { "findings/naming.jsonl": [[]] }, { partial: true })
      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({ errors: ["findings/naming.jsonl: 1行目: オブジェクトではありません"], missing: [] })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("指摘ファイルの無い観点があれば止め、partialなら未完了として保存する", () =>
    Effect.gen(function* () {
      const stopped = yield* review(PATHS, { "findings/naming.jsonl": [] })
      expect(failureOf(stopped.finished)).toStrictEqual(new MissingFindings({ criteria: ["security/input"] }))
      const saved = yield* finishRun({ workDirectory: WORK, partial: true })
      expect(saved).toStrictEqual({ resultFile: RESULT, successful: false, findings: 0, missing: ["security/input"] })
      const files = yield* (yield* TestFiles).read
      const parsed = parseSarif(text(files, RESULT) ?? "")
      expect(parsed.ok && parsed.run.successful).toBe(false)
      expect(parsed.ok && parsed.run.criteria.map((criterion) => [criterion.id, criterion.completed])).toStrictEqual([
        ["naming", true],
        ["security/input", false]
      ])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRun の差分", () => {
  it.effect("指摘の付いた変更は両側の中身を入れ、変更していないファイルは変更後だけ入れる", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(DIFF, {
        "diff.json": DIFF_SPEC,
        "findings/naming.jsonl": [
          { file: "new-name.c", startLine: 1, message: "名前を変えた後" },
          { file: "same.c", startLine: 1, message: "変更していない" }
        ],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(Exit.isSuccess(finished)).toBe(true)
      const parsed = parseSarif(text(files, RESULT) ?? "")
      expect(parsed.ok && parsed.run).toMatchObject({
        kind: "diff",
        diff: {
          before: { label: "main (a1b2c3d)", revision: BEFORE_REVISION },
          after: { workingTree: "v2" },
          pairs: [{ status: "renamed", before: 2, after: 0 }]
        },
        artifacts: [
          { side: "after", path: "new-name.c", contents: "renamed!\n" },
          { side: "after", path: "same.c", contents: "same\n" },
          { side: "before", path: "old-name.c", contents: "renamed\n" }
        ],
        findings: [{ artifactIndex: 0 }, { artifactIndex: 1 }]
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRun の差分の誤り", () => {
  it.effect("削除したファイルへの指摘は、変更後の状態に無いので拒む", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(DIFF, {
        "diff.json": DIFF_SPEC,
        "findings/naming.jsonl": [{ file: "del.c", startLine: 1, message: "m" }],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({ errors: ["findings/naming.jsonl: 1行目: 変更後の状態のdel.cがありません(v2/del.c)"], missing: [] })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("diff.jsonが無いか壊れていれば、指摘ファイルの誤りと一緒に挙げる", () =>
    Effect.gen(function* () {
      const missing = yield* review(DIFF, { "findings/naming.jsonl": [[]] })
      expect(failureOf(missing.finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "diff.json: ありません。比べる2つの状態と、変更の一覧を書いてください",
            "findings/naming.jsonl: 1行目: オブジェクトではありません"
          ],
          missing: ["security/input"]
        })
      )
      yield* writeFile(`${WORK}/diff.json`, JSON.stringify({ ...DIFF_SPEC, changes: [{ status: "added", before: "x.c" }] }))
      const broken = yield* Effect.exit(finishRun({ workDirectory: WORK, partial: true }))
      expect(failureOf(broken)).toStrictEqual(
        new InvalidFindings({
          errors: ["diff.json: changes[0]: addedにはafterだけを書きます", "findings/naming.jsonl: 1行目: オブジェクトではありません"],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("変更の一覧のファイルが状態のフォルダに無ければ挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(DIFF, {
        "diff.json": {
          ...DIFF_SPEC,
          changes: [
            { status: "modified", before: "mod.c", after: "gone.c" },
            { status: "deleted", before: "lost.c" }
          ]
        },
        "findings/naming.jsonl": [],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "diff.json: changes[0].after: 変更後の状態にありません(gone.c)",
            "diff.json: changes[1].before: 変更前の状態にありません(lost.c)"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRun の作業状態", () => {
  it.effect("作業状態が無いか壊れたフォルダと、一時フォルダの外は拒む", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(finishRun({ workDirectory: "/tmp/none", partial: false }))
      expect(failureOf(exit)).toBeInstanceOf(InvalidManifest)
      expect(failureOf(exit)).toMatchObject({ workDirectory: "/tmp/none" })
      yield* writeFile("/tmp/bad/manifest.json", "{}")
      const bad = yield* Effect.exit(finishRun({ workDirectory: "/tmp/bad", partial: false }))
      expect(failureOf(bad)).toBeInstanceOf(InvalidManifest)
      expect(failureOf(bad)).toMatchObject({ detail: "tool: オブジェクトではありません" })
      const outside = yield* Effect.exit(finishRun({ workDirectory: "/elsewhere", partial: false }))
      expect(failureOf(outside)).toBeInstanceOf(InvalidManifest)
      expect(failureOf(outside)).toMatchObject({ workDirectory: "/elsewhere" })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})
