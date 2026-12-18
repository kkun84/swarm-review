import { assert, describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { TestClock } from "effect/testing"
import { parseSarif } from "../core/parse-run.ts"
import { TestFiles, testLayer } from "../layers/test/index.ts"
import { beginRun, type BeginSubject } from "./begin-run.ts"
import { checkRun, finishRun } from "./finish-run.ts"
import { MissingFindings, type CheckError, type FinishError } from "./errors.ts"
import { Entropy, FileStore } from "./ports.ts"

const START = Date.UTC(2026, 11, 11, 8, 13, 0)
const WORK = "/tmp/reviewdesk-1"
const HISTORY = ".review-history"

const WORKSPACE = {
  "review-criteria/naming.md": "---\nshortDescription: 命名規則\nfullDescription: 名前が役割を表すかを見る。\n---\n# 命名規則\n",
  "review-criteria/security/input.md":
    "---\nshortDescription: 入力検証\nfullDescription: 外からの入力を確かめているかを見る。\n---\n# 入力検証\n",
  "src/app/main.c": "int tmp2;\n",
  "v2/mod.c": "new\n"
}

const INITIAL: ReadonlySet<string> = new Set(Object.keys(WORKSPACE))

const PATHS: BeginSubject = { kind: "paths", targets: ["src"] }
const DIFF: BeginSubject = { kind: "diff" }

const lines = (...findings: ReadonlyArray<object>): string => findings.map((finding) => `${JSON.stringify(finding)}\n`).join("")

const finding = (file: string, startLine: number) => ({ file, startLine, message: "m" })

const COMPLETE = { "findings/naming.jsonl": lines(finding("src/app/main.c", 1)), "findings/security__input.jsonl": "" }

const diffInputs = (workingTree: string, changedLine: string) => ({
  "before/mod.c": "old\n",
  "changes.json": JSON.stringify({
    before: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d", label: "main (a1b2c3d)" },
    after: { workingTree },
    changes: [{ status: "modified", before: "mod.c", after: "mod.c" }]
  }),
  "diff.patch": ["--- mod.c", "+++ mod.c", "@@ -1 +1 @@", "-old", `+${changedLine}`, ""].join("\n")
})

const DIFF_COMPLETE = {
  ...diffInputs("v2", "new"),
  "findings/naming.jsonl": lines(finding("mod.c", 1)),
  "findings/security__input.jsonl": ""
}

const layoutOf = (files: ReadonlyMap<string, Uint8Array>) => {
  const added = [...files.keys()].filter((path) => !INITIAL.has(path)).toSorted((left, right) => left.localeCompare(right))

  return {
    work: added.filter((path) => path.startsWith(`${WORK}/`)),
    history: added.filter((path) => path.startsWith(`${HISTORY}/`)),
    stray: added.filter((path) => !path.startsWith(`${WORK}/`) && !path.startsWith(`${HISTORY}/`))
  }
}

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

const writeWork = (work: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const store = yield* FileStore

    for (const [path, content] of Object.entries(work)) {
      yield* store.write(`${WORK}/${path}`, new TextEncoder().encode(content))
    }
  })

const start = (subject: BeginSubject) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START)

    return yield* beginRun({
      subject,
      criteriaFolder: "review-criteria",
      historyFolder: HISTORY,
      tool: { name: "reviewdesk", version: "0.1.0" }
    })
  })

const layoutNow = Effect.gen(function* () {
  return layoutOf(yield* (yield* TestFiles).read)
})

const finishing = (subject: BeginSubject, work: Readonly<Record<string, string>>, partial = false) =>
  Effect.gen(function* () {
    yield* start(subject)
    yield* writeWork(work)
    const exit = yield* Effect.exit(finishRun({ workDirectory: WORK, partial }))

    return { exit, layout: yield* layoutNow, files: yield* (yield* TestFiles).read }
  })

const textOf = (files: ReadonlyMap<string, Uint8Array>, path: string): string => new TextDecoder().decode(files.get(path))

type Stage = () => Effect.Effect<unknown, CheckError | FinishError, FileStore | Entropy>

const provide = Effect.provide(testLayer({ files: WORKSPACE }))

describe("実行ライフサイクルの契約: begin", () => {
  it.effect("成功すると、作業フォルダを作り、履歴フォルダと他の場所には何も書かない", () =>
    Effect.gen(function* () {
      yield* start(PATHS)
      const layout = yield* layoutNow

      expect(layout.work).toContain(`${WORK}/manifest.json`)
      expect(layout.history).toStrictEqual([])
      expect(layout.stray).toStrictEqual([])
    }).pipe(provide)
  )
})

const FAILURES = [
  { label: "指摘ファイルが無い観点がある", subject: PATHS, work: {}, tag: "MissingFindings" },
  {
    label: "指摘ファイルがJSON Linesとして読めない",
    subject: PATHS,
    work: { ...COMPLETE, "findings/naming.jsonl": "{\n" },
    tag: "InvalidFindings"
  },
  {
    label: "指摘が、ワークスペースに無いファイルを指す",
    subject: PATHS,
    work: { ...COMPLETE, "findings/naming.jsonl": lines(finding("nope.c", 1)) },
    tag: "InvalidFindings"
  },
  {
    label: "差分のレビューで、指摘が変更された行の外にある",
    subject: DIFF,
    work: { ...DIFF_COMPLETE, "findings/naming.jsonl": lines(finding("mod.c", 2)) },
    tag: "InvalidFindings"
  }
] as const

describe("実行ライフサイクルの契約: finishの失敗", () => {
  it.effect.each(FAILURES.map((failure) => [failure.label, failure] as const))(
    "%s時は、作業フォルダを残し、履歴フォルダには結果ファイルも一時ファイルも残さない",
    ([, { subject, work, tag }]) =>
      Effect.gen(function* () {
        const { exit, layout } = yield* finishing(subject, work)

        expect(failureOf(exit)?._tag).toBe(tag)
        expect(layout.work).toContain(`${WORK}/manifest.json`)
        expect(layout.history).toStrictEqual([])
        expect(layout.stray).toStrictEqual([])
      }).pipe(provide)
  )
})

describe("実行ライフサイクルの契約: --partial", () => {
  const ONE_FINDING_FILE = { "findings/naming.jsonl": lines(finding("src/app/main.c", 1)) }

  it.effect("付けなければ、未完了の観点を挙げて止まり、履歴フォルダに何も書かない", () =>
    Effect.gen(function* () {
      const { exit, layout } = yield* finishing(PATHS, ONE_FINDING_FILE)

      expect(failureOf(exit)).toStrictEqual(new MissingFindings({ criteria: ["security/input"] }))
      expect(layout.history).toStrictEqual([])
    }).pipe(provide)
  )

  it.effect("付ければ、未完了の観点を通知に書いた、読める結果ファイルを作り、作業フォルダを消す", () =>
    Effect.gen(function* () {
      const { exit, layout, files } = yield* finishing(PATHS, ONE_FINDING_FILE, true)
      assert(Exit.isSuccess(exit))
      const text = textOf(files, exit.value.resultFile)
      const parsed = parseSarif(text)

      expect(exit.value).toMatchObject({ successful: false, findings: 1, missing: ["security/input"] })
      expect(text).toContain('"executionSuccessful": false')
      expect(text).toMatch(/"toolExecutionNotifications": \[\s*\{/u)
      assert(parsed.ok)
      expect(parsed.run.successful).toBe(false)
      expect([parsed.run.rules.map(({ id }) => id), parsed.run.criteria?.unfinished]).toStrictEqual([
        ["naming", "security/input"],
        ["security/input"]
      ])
      expect(layout).toStrictEqual({ work: [], history: [exit.value.resultFile], stray: [] })
    }).pipe(provide)
  )
})

const SUCCESSES = [
  { label: "パスのレビュー", subject: PATHS, work: COMPLETE },
  { label: "差分のレビュー", subject: DIFF, work: DIFF_COMPLETE }
] as const

describe("実行ライフサイクルの契約: finishの成功", () => {
  it.effect.each(SUCCESSES.map((success) => [success.label, success] as const))(
    "%sは、結果ファイルをちょうど1件作り、作業フォルダを消し、結果ファイルを読み直せる",
    ([, { subject, work }]) =>
      Effect.gen(function* () {
        const { exit, layout, files } = yield* finishing(subject, work)
        assert(Exit.isSuccess(exit))

        expect(exit.value).toMatchObject({ successful: true, findings: 1, missing: [] })
        expect(layout).toStrictEqual({ work: [], history: [exit.value.resultFile], stray: [] })
        expect(exit.value.resultFile.endsWith(".reviewdesk.sarif")).toBe(true)
        expect(parseSarif(textOf(files, exit.value.resultFile)).ok).toBe(true)
      }).pipe(provide)
  )
})

const OUTSIDE = ["../x.c", "/abs/x.c"] as const

describe("実行ライフサイクルの契約: ワークスペースの外を指すパス", () => {
  it.effect.each(OUTSIDE)("beginは、対象に%sがあれば作業フォルダも作らずに拒む", (target) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(start({ kind: "paths", targets: ["src", target] }))

      expect(failureOf(exit)?._tag).toBe("InvalidTarget")
      expect(yield* layoutNow).toStrictEqual({ work: [], history: [], stray: [] })
    }).pipe(provide)
  )

  const STAGES: ReadonlyArray<readonly [string, Stage]> = [
    ["check", () => checkRun({ workDirectory: WORK, findings: "findings/naming.jsonl" })],
    ["finish", () => finishRun({ workDirectory: WORK, partial: false })]
  ]

  const OUTSIDE_WORK = [
    ...OUTSIDE.map((path) => ({
      label: `指摘のファイルが${path}`,
      subject: PATHS,
      work: { ...COMPLETE, "findings/naming.jsonl": lines(finding(path, 1)) }
    })),
    ...["../v2", "/abs/v2"].map((tree) => ({
      label: `差分の作業ツリーが${tree}`,
      subject: DIFF,
      work: { ...DIFF_COMPLETE, ...diffInputs(tree, "new") }
    }))
  ]

  it.effect.each(
    STAGES.flatMap(([stage, run]) => OUTSIDE_WORK.map((outside) => [`${stage}は、${outside.label}なら拒む`, { run, ...outside }] as const))
  )("%s。履歴フォルダと作業フォルダ以外に何も書かない", ([, { run, subject, work }]) =>
    Effect.gen(function* () {
      yield* start(subject)
      yield* writeWork(work)
      const exit = yield* Effect.exit(run())
      const layout = yield* layoutNow

      expect(failureOf(exit)?._tag).toBe("InvalidFindings")
      expect(layout.history).toStrictEqual([])
      expect(layout.stray).toStrictEqual([])
      expect(layout.work).toContain(`${WORK}/manifest.json`)
    }).pipe(provide)
  )
})
