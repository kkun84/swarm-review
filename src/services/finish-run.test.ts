import { assert, describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { parseSarif } from "../core/parse-run.ts"
import { TestFiles, testLayer, type TestOptions } from "../layers/test/index.ts"
import { beginRun, type BeginSubject } from "./begin-run.ts"
import { checkRun, finishRun, type FinishOptions } from "./finish-run.ts"
import { FileStore } from "./ports.ts"
import { InvalidFindings, InvalidManifest, MissingFindings, UnknownFindingsFile } from "./errors.ts"

const START = Date.UTC(2026, 11, 11, 8, 13, 0)
const RESULT = ".review-history/20261211-171300-0001.reviewdesk.sarif"
const WORK = "/tmp/reviewdesk-1"

const workspace: TestOptions["files"] = {
  "review-criteria/naming.md": "---\nshortDescription: 命名規則\nfullDescription: 名前が役割を表すかを見る。\n---\n# 命名規則\n",
  "review-criteria/security/input.md":
    "---\nshortDescription: 入力検証\nfullDescription: 外からの入力を確かめているかを見る。\n---\n# 入力検証\n",
  "src/app/main.c": "int tmp2;\n",
  "src/app/clean.c": "int ok;\n",
  "src/app/logo.png": new Uint8Array([0x89, 0x50, 0, 1]),
  "lib/util.c": "int util;\n",
  "v2/mod.c": "new\n",
  "v2/add.c": "added\n",
  "v2/new-name.c": "renamed!\n",
  "v2/same.c": "same\n",
  "v2/long.c": "a\nb\nC\nd\ne\n"
}

interface FixLine {
  readonly description: string
  readonly lines: ReadonlyArray<string>
}

type FindingsFile = ReadonlyArray<Readonly<Record<string, string | number | FixLine>> | ReadonlyArray<never>>

interface DiffFile {
  readonly before: Readonly<Record<string, string>>
  readonly after: Readonly<Record<string, string>>
  readonly changes: ReadonlyArray<Readonly<Record<string, string>>>
}

const workspaceFiles: ReadonlySet<string> = new Set(Object.keys(workspace))

interface RawFile {
  readonly text: string
}

type WorkFile = FindingsFile | DiffFile | RawFile

const beforeFiles = {
  "mod.c": "old\n",
  "del.c": "gone\n",
  "old-name.c": "renamed\n",
  "same.c": "same\n",
  "long.c": "a\nb\nc\nd\ne\n"
}

const BEFORE_REVISION = { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" }

const DIFF_SPEC: DiffFile = {
  before: { ...BEFORE_REVISION, label: "main (a1b2c3d)" },
  after: { workingTree: "v2" },
  changes: [
    { status: "added", after: "add.c" },
    { status: "deleted", before: "del.c" },
    { status: "modified", before: "mod.c", after: "mod.c" },
    { status: "renamed", before: "old-name.c", after: "new-name.c" },
    { status: "modified", before: "long.c", after: "long.c" }
  ]
}

const PATCH_TEXT = [
  "diff --git add.c add.c",
  "new file mode 100644",
  "--- /dev/null",
  "+++ add.c",
  "@@ -0,0 +1 @@",
  "+added",
  "diff --git del.c del.c",
  "deleted file mode 100644",
  "--- del.c",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-gone",
  "diff --git mod.c mod.c",
  "--- mod.c",
  "+++ mod.c",
  "@@ -1 +1 @@",
  "-old",
  "+new",
  "diff --git old-name.c new-name.c",
  "similarity index 50%",
  "rename from old-name.c",
  "rename to new-name.c",
  "--- old-name.c",
  "+++ new-name.c",
  "@@ -1 +1 @@",
  "-renamed",
  "+renamed!",
  "diff --git long.c long.c",
  "--- long.c",
  "+++ long.c",
  "@@ -2,3 +2,3 @@",
  " b",
  "-c",
  "+C",
  " d",
  ""
].join("\n")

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
  "text" in content
    ? content.text
    : Array.isArray(content)
      ? content.map((line) => `${JSON.stringify(line)}\n`).join("")
      : JSON.stringify(content)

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
      tool: { name: "reviewdesk", version: "0.1.0" }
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
  it.effect("指摘をSARIFにまとめ、指摘があるファイルの中身を入れ、作業状態を消す", () =>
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
        files: ["src/app/clean.c", "src/app/logo.png", "src/app/main.c"],
        successful: true,
        startTime: "2026-12-11T08:13:00.000Z",
        endTime: "2026-12-11T08:21:00.000Z",
        rules: [
          { id: "naming", shortDescription: "命名規則" },
          { id: "security/input", shortDescription: "入力検証" }
        ],
        criteria: {
          folder: "review-criteria",
          documents: [
            { ruleId: "naming", body: "# 命名規則\n" },
            { ruleId: "security/input", body: "# 入力検証\n" }
          ],
          unfinished: []
        },
        artifacts: [
          { side: undefined, path: "lib/util.c", contents: "int util;\n" },
          { side: undefined, path: "src/app/main.c", contents: "int tmp2;\n" }
        ],
        findings: [
          {
            ruleId: "naming",
            artifactIndex: 1,
            region: { startLine: 1, startColumn: 5, endColumn: 9 }
          },
          { ruleId: "naming", artifactIndex: 0 }
        ]
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRunのレビューしたファイル", () => {
  it.effect("対象のフォルダの中のファイルを、履歴フォルダとバージョン管理のフォルダを除いて、レビューしたファイルに挙げる", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(
        { kind: "paths", targets: [".", "lib/util.c"] },
        { "findings/naming.jsonl": NO_INPUT, "findings/security__input.jsonl": NO_INPUT }
      )

      expect(Exit.isSuccess(finished)).toBe(true)
      const parsed = parseSarif(text(files, RESULT) ?? "")
      assert(parsed.ok && parsed.run.kind === "paths")
      expect(parsed.run.targets).toStrictEqual([{ path: "", directory: true }])
      expect(parsed.run.files).toStrictEqual(["README.md", "lib/util.c", "review-criteria/naming.md", "review-criteria/security/input.md"])
    }).pipe(
      Effect.provide(
        testLayer({
          files: {
            ...Object.fromEntries(Object.entries(workspace).filter(([path]) => path.startsWith("review-criteria/"))),
            "README.md": "# app\n",
            "lib/util.c": "int util;\n",
            ".git/config": "[core]\n",
            "node_modules/x/index.js": "x\n",
            ".review-history/2026-12-10_09-00-00_0001.reviewdesk.sarif": "{}\n"
          },
          others: ["review.sock"]
        })
      )
    )
  )

  it.effect("対象のファイルは、フォルダの外にあってもレビューしたファイルに挙げる", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(
        { kind: "paths", targets: ["src/app", "lib/util.c"] },
        { "findings/naming.jsonl": NO_INPUT, "findings/security__input.jsonl": NO_INPUT }
      )

      expect(Exit.isSuccess(finished)).toBe(true)
      const parsed = parseSarif(text(files, RESULT) ?? "")
      assert(parsed.ok && parsed.run.kind === "paths")
      expect(parsed.run.files).toStrictEqual(["lib/util.c", "src/app/clean.c", "src/app/logo.png", "src/app/main.c"])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRunの修正案", () => {
  it.effect("修正案を、スナップショットの指摘の行を置き換える形で書く", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(PATHS, {
        "findings/naming.jsonl": [
          { file: "src/app/main.c", startLine: 1, message: "tmp2", fix: { description: "名前を変える", lines: ["int count;"] } }
        ],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(Exit.isSuccess(finished)).toBe(true)
      const parsed = parseSarif(text(files, RESULT) ?? "")
      assert(parsed.ok)
      expect(parsed.run.findings[0]?.fix).toStrictEqual({ description: "名前を変える", lines: ["int count;"] })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("ファイルに無い行を置き換える修正案の付いた指摘は、指摘の場所とともに挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(PATHS, {
        "findings/naming.jsonl": [
          { file: "src/app/main.c", startLine: 5, endLine: 6, message: "m", fix: { description: "消す", lines: [] } }
        ],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "findings/naming.jsonl: 1行目: src/app/main.cに、指摘の位置(5〜6行目)がありません。行と列は、ファイルの行数と各行の長さの中に収めてください"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRunの指摘ファイルの検証", () => {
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
      expect(parsed.ok && parsed.run.criteria?.unfinished).toStrictEqual(["security/input"])
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

const DIFF_WORK = { "changes.json": DIFF_SPEC, "diff.patch": { text: PATCH_TEXT } }

describe("finishRunの差分", () => {
  it.effect("指摘がある変更は両側の中身を入れ、追加したファイルは変更後だけ入れる", () =>
    Effect.gen(function* () {
      const { finished, files } = yield* review(DIFF, {
        ...DIFF_WORK,
        "findings/naming.jsonl": [
          { file: "new-name.c", startLine: 1, message: "名前を変えた後" },
          { file: "add.c", startLine: 1, message: "追加した" },
          { file: "long.c", startLine: 3, endLine: 4, endColumn: 1, message: "次の行の頭まで" }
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
          changes: [
            { status: "added", before: null, after: "add.c" },
            { status: "deleted", before: "del.c", after: null },
            { status: "modified", before: "long.c", after: "long.c" },
            { status: "modified", before: "mod.c", after: "mod.c" },
            { status: "renamed", before: "old-name.c", after: "new-name.c" }
          ]
        },
        artifacts: [
          { side: "after", path: "add.c", contents: "added\n" },
          { side: "after", path: "long.c", contents: "a\nb\nC\nd\ne\n" },
          { side: "after", path: "new-name.c", contents: "renamed!\n" },
          { side: "before", path: "long.c", contents: "a\nb\nc\nd\ne\n" },
          { side: "before", path: "old-name.c", contents: "renamed\n" }
        ],
        findings: [{ artifactIndex: 2 }, { artifactIndex: 0 }, { artifactIndex: 1 }]
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRunの差分の誤り", () => {
  it.effect("変更された行の外への指摘は、外れた行と変更された行を挙げて拒む", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(DIFF, {
        ...DIFF_WORK,
        "findings/naming.jsonl": [
          { file: "long.c", startLine: 2, endLine: 4, message: "前後に広がる" },
          { file: "same.c", startLine: 1, message: "変更していない" },
          { file: "del.c", startLine: 1, message: "削除した" }
        ],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "findings/naming.jsonl: 1行目: long.cの2、4行目は変更された行ではありません。long.cで変更された行は3行目です",
            "findings/naming.jsonl: 2行目: same.cには変更された行がありません。差分のレビューでは、指摘を変更された行に付けます",
            "findings/naming.jsonl: 3行目: del.cには変更された行がありません。差分のレビューでは、指摘を変更された行に付けます"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("changes.jsonとdiff.patchが無いか壊れていれば、指摘ファイルの誤りと一緒に挙げる", () =>
    Effect.gen(function* () {
      const missing = yield* review(DIFF, { "findings/naming.jsonl": [[]] })
      expect(failureOf(missing.finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "changes.json: ありません。比べる2つの状態と、変更の一覧を書いてください",
            "diff.patch: ありません。GitかSVNで作った差分を書いてください",
            "findings/naming.jsonl: 1行目: オブジェクトではありません"
          ],
          missing: ["security/input"]
        })
      )
      yield* writeFile(`${WORK}/changes.json`, JSON.stringify({ ...DIFF_SPEC, changes: [{ status: "added", before: "x.c" }] }))
      yield* writeFile(`${WORK}/diff.patch`, "--- a.c\n+++ a.c\n@@ -1 +1 @@\n+x\n")
      const broken = yield* Effect.exit(finishRun({ workDirectory: WORK, partial: true }))
      expect(failureOf(broken)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "changes.json: changes[0]: addedにはafterだけを書きます",
            "diff.patch: 3行目: ハンクの行数がヘッダーの指定より少ないか、+、-、空白以外で始まる行が含まれています",
            "findings/naming.jsonl: 1行目: オブジェクトではありません"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("差分のファイルが変更の一覧に無いか、一覧のファイルが状態のフォルダに無ければ挙げる", () =>
    Effect.gen(function* () {
      const { finished } = yield* review(DIFF, {
        "changes.json": {
          ...DIFF_SPEC,
          changes: [
            { status: "modified", before: "mod.c", after: "gone.c" },
            { status: "deleted", before: "lost.c" }
          ]
        },
        "diff.patch": { text: "--- a/mod.c\t(revision 3)\n+++ b/mod.c\t(working copy)\n@@ -1 +1 @@\n-old\n+new\n" },
        "findings/naming.jsonl": [],
        "findings/security__input.jsonl": NO_INPUT
      })

      expect(failureOf(finished)).toStrictEqual(
        new InvalidFindings({
          errors: [
            "diff.patch: 変更後のb/mod.cが、changes.jsonの変更の一覧にありません。差分のパスは、状態のフォルダからの相対パスにしてください",
            "changes.json: changes[0].after: 変更後の状態にありません(gone.c)",
            "changes.json: changes[1].before: 変更前の状態にありません(lost.c)"
          ],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("checkRun", () => {
  it.effect("指摘ファイル1つを、finishと同じ検査で確かめる", () =>
    Effect.gen(function* () {
      yield* review(DIFF, {
        ...DIFF_WORK,
        "findings/naming.jsonl": [{ file: "same.c", startLine: 1, message: "変更していない" }],
        "findings/security__input.jsonl": [{ file: "mod.c", startLine: 1, message: "変更した" }]
      })

      const good = yield* checkRun({ workDirectory: WORK, findings: "findings/security__input.jsonl" })
      expect(good).toStrictEqual({ findings: 1 })
      const bad = yield* Effect.exit(checkRun({ workDirectory: WORK, findings: "findings/naming.jsonl" }))
      expect(failureOf(bad)).toStrictEqual(
        new InvalidFindings({
          errors: ["findings/naming.jsonl: 1行目: same.cには変更された行がありません。差分のレビューでは、指摘を変更された行に付けます"],
          missing: []
        })
      )
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )

  it.effect("作業フォルダを渡せば差分と変更の一覧だけを確かめ、無い指摘ファイルと知らないファイルは拒む", () =>
    Effect.gen(function* () {
      yield* review(DIFF, DIFF_WORK)

      expect(yield* checkRun({ workDirectory: WORK, findings: undefined })).toStrictEqual({ findings: 0 })
      const absent = yield* Effect.exit(checkRun({ workDirectory: WORK, findings: "findings/naming.jsonl" }))
      expect(failureOf(absent)).toStrictEqual(new InvalidFindings({ errors: ["findings/naming.jsonl: ありません"], missing: [] }))
      const unknown = yield* Effect.exit(checkRun({ workDirectory: WORK, findings: "findings/other.jsonl" }))
      expect(failureOf(unknown)).toStrictEqual(new UnknownFindingsFile({ workDirectory: WORK, findings: "findings/other.jsonl" }))
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})

describe("finishRunの作業状態", () => {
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

  it.effect("書き換えられた観点の控えは、誤りを全部挙げて拒む", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START)

      const started = yield* beginRun({
        subject: PATHS,
        criteriaFolder: "review-criteria",
        historyFolder: ".review-history",
        tool: { name: "reviewdesk", version: "0.1.0" }
      })

      yield* writeFile(`${started.workDirectory}/criteria/naming.md`, "---\nshortDescription: ''\nfullDescription: ''\n---\n")
      yield* writeFile(`${started.workDirectory}/findings/naming.jsonl`, "")
      yield* writeFile(`${started.workDirectory}/findings/security__input.jsonl`, "")

      const exit = yield* Effect.exit(finishRun({ workDirectory: started.workDirectory, partial: false }))

      expect(failureOf(exit)).toMatchObject({
        detail: "criteria/naming.md: shortDescription: 空の文字列です\ncriteria/naming.md: fullDescription: 空の文字列です"
      })
    }).pipe(Effect.provide(testLayer({ files: workspace })))
  )
})
