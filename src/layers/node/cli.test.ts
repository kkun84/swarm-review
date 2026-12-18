import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest"
import { ACTION_STATES, responseErrorMessage } from "../../core/finding-response.ts"
import { parseSarif } from "../../core/parse-run.ts"
import { renderSarif } from "../../core/review-run.ts"
import {
  ALLOWED_CASES,
  labeled,
  REFUSED_CASES,
  RESPONSE_AUTHORS,
  RESPONSE_TEXT,
  sarifInState,
  stateAfter,
  type ResponseCase
} from "../test/response-matrix.ts"
import { findingGuid, sampleRun } from "../test/runs.ts"
import { main } from "./cli.ts"

let root = ""

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

const write = async (files: Readonly<Record<string, string | Uint8Array>>): Promise<void> => {
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), content)
    })
  )
}

const cli = (...argv: ReadonlyArray<string>) => main(argv, root, "0.0.0")

const begun = async (...argv: ReadonlyArray<string>) => {
  const result = await cli("begin", ...argv)
  const output = result.output

  if (!("workDirectory" in output)) {
    throw new TypeError(JSON.stringify(output))
  }

  return { ...result, workDirectory: output.workDirectory, findings: join(output.workDirectory, "findings/naming.jsonl"), output }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "reviewdesk-cli-"))
  await write({ "rc/naming.md": "---\nshortDescription: 命名\nfullDescription: 名前を見る。\n---\n# 命名\n", "src/a.c": "int a;\n" })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("main", () => {
  it("引数の誤りも、JSONのok: falseと終了コード2で返す", async () => {
    const cases = [
      ["begin", "--bogus"],
      ["begin", "src"],
      ["begin", "--criteria", "rc", "--diff", "v1"],
      ["check"],
      ["finish"],
      ["nope"],
      ["review-board", "--review-request", "5", "r.sarif"],
      ["review-board", "--server", "rb.example.com", "--review-request", "5", "r.sarif"],
      ["review-board", "--server", "https://rb.example.com", "--review-request", "05", "r.sarif"],
      ["review-board", "--server", "https://rb.example.com", "--review-request", "5"],
      ["findings"],
      ["findings", "a.sarif", "b.sarif"],
      ["table", "--output", "t.csv"],
      ["table", "r.sarif"],
      ["reply", "--finding", "g", "--author", "a", "--message", "m"],
      ["reply", "--author", "a", "--message", "m", "r.sarif"],
      ["reply", "--finding", "g", "--message", "m", "r.sarif"],
      ["reply", "--finding", "g", "--author", "a", "--state", "done", "--message", "m", "r.sarif"],
      ["reply", "--finding", "g", "--author", "a", "r.sarif"]
    ]

    const results = await Promise.all(cases.map((argv) => cli(...argv)))

    for (const result of results) {
      expect(result.exitCode).toBe(2)
      expect(result.output).toMatchObject({ ok: false })
      expect(JSON.stringify(result.output)).toContain("使い方:")
    }
  })

  it("ワークスペース全体(.)をレビューした実行は、読み手が読め、作業フォルダは消える", async () => {
    await write({ ".review-history/20261210-000000-0000.reviewdesk.sarif": "{}" })
    const started = await begun("--criteria", "rc", ".")
    expect(started.output).toMatchObject({ ok: true, kind: "paths", targets: [""] })
    expect(started.workDirectory.startsWith(tmpdir())).toBe(true)
    expect(started.output.criteria).toStrictEqual([
      { id: "naming", shortDescription: "命名", file: join(started.workDirectory, "criteria/naming.md"), findings: started.findings }
    ])
    await writeFile(started.findings, `${JSON.stringify({ file: "src/a.c", startLine: 1, message: "m" })}\n`)
    const finished = await cli("finish", started.workDirectory)
    expect(finished).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
    assert("resultFile" in finished.output)
    expect(finished.output.resultFile).toMatch(/^\.review-history\/\d{8}-\d{6}-[0-9a-f]{4}\.reviewdesk\.sarif$/u)
    expect(parseSarif(await readFile(join(root, finished.output.resultFile), "utf8")).ok).toBe(true)
    expect(await exists(started.workDirectory)).toBe(false)
  })
})

describe("mainの差分", () => {
  it("差分では、checkで変更された行の外への指摘を見つけ、変更前のリビジョンと比べられる", async () => {
    await write({ "src/b.c": "one\nTWO\nthree\n" })
    const started = await begun("--criteria", "rc", "--diff")
    const { workDirectory } = started
    expect(started.output).toMatchObject({
      ok: true,
      kind: "diff",
      beforeDirectory: join(workDirectory, "before"),
      afterDirectory: join(workDirectory, "after"),
      diffFile: join(workDirectory, "diff.patch"),
      changesFile: join(workDirectory, "changes.json")
    })
    await mkdir(join(workDirectory, "before"))
    await writeFile(join(workDirectory, "before/a.c"), "int b;\n")
    await writeFile(join(workDirectory, "before/b.c"), "one\ntwo\nthree\n")
    await writeFile(
      join(workDirectory, "diff.patch"),
      [
        "--- a.c",
        "+++ a.c",
        "@@ -1 +1 @@",
        "-int b;",
        "+int a;",
        "--- b.c",
        "+++ b.c",
        "@@ -1,3 +1,3 @@",
        " one",
        "-two",
        "+TWO",
        " three",
        ""
      ].join("\n")
    )
    await writeFile(
      join(workDirectory, "changes.json"),
      JSON.stringify({
        before: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d", label: "main" },
        after: { workingTree: "src", label: "作業ツリー" },
        changes: [
          { status: "modified", before: "a.c", after: "a.c" },
          { status: "modified", before: "b.c", after: "b.c" }
        ]
      })
    )
    expect(await cli("check", workDirectory)).toStrictEqual({ exitCode: 0, output: { ok: true, findings: 0 } })
    await writeFile(started.findings, `${JSON.stringify({ file: "b.c", startLine: 1, endLine: 2, message: "m" })}\n`)
    const rejected = await cli("check", started.findings)
    expect(rejected).toMatchObject({ exitCode: 1, output: { ok: false } })
    expect(JSON.stringify(rejected.output)).toContain("b.cの1行目は変更された行ではありません。b.cで変更された行は2行目です")
    await writeFile(started.findings, `${JSON.stringify({ file: "a.c", startLine: 1, message: "m" })}\n`)
    expect(await cli("check", started.findings)).toStrictEqual({ exitCode: 0, output: { ok: true, findings: 1 } })
    const finished = await cli("finish", workDirectory)
    expect(finished).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
    assert("resultFile" in finished.output)
    const parsed = parseSarif(await readFile(join(root, finished.output.resultFile), "utf8"))
    assert(parsed.ok)
    expect(parsed.run.artifacts.map((artifact) => [artifact.side, artifact.path, artifact.contents])).toStrictEqual([
      ["after", "a.c", "int a;\n"],
      ["before", "a.c", "int b;\n"]
    ])
    assert(parsed.run.kind === "diff")
    expect(parsed.run.diff.before).toStrictEqual({
      label: "main",
      revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" }
    })
    expect(await exists(workDirectory)).toBe(false)
  })
})

describe("mainの絶対パス", () => {
  it("beginはワークスペースの中の絶対パスを相対パスに直し、外の絶対パスは拒む", async () => {
    const started = await begun("--criteria", "rc", join(root, "src"))
    expect(started.output).toMatchObject({ ok: true, kind: "paths", targets: ["src"] })
    const outside = await cli("begin", "--criteria", "rc", tmpdir())
    expect(outside).toMatchObject({ exitCode: 1, output: { ok: false } })
    expect(JSON.stringify(outside.output)).toContain("ワークスペースの中を相対パスで指定してください")
  })

  it("finishはフォルダへの指摘を場所とともに挙げ、直すまで作業フォルダを残す", async () => {
    const started = await begun("--criteria", "rc", "src")
    await writeFile(started.findings, `${JSON.stringify({ file: "src", startLine: 1, message: "m" })}\n`)
    const rejected = await cli("finish", started.workDirectory)
    expect(rejected).toMatchObject({ exitCode: 1, output: { ok: false } })
    expect(JSON.stringify(rejected.output)).toContain("findings/naming.jsonl: 1行目: ワークスペースのsrcをファイルとして読めません")
    await writeFile(started.findings, `${JSON.stringify({ file: "src/a.c", startLine: 1, message: "m" })}\n`)
    expect(await cli("finish", started.workDirectory)).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
  })

  it("作業フォルダでない場所のfinishは、終了コード1で理由を返す", async () => {
    const finished = await cli("finish", "../elsewhere")
    expect(finished).toMatchObject({ exitCode: 1, output: { ok: false } })
  })
})

describe("mainのtable", () => {
  const HISTORY = ".review-history/20261213-073503-e688.reviewdesk.sarif"

  it("tableで、指摘の一覧をCSVファイルに書き出す", async () => {
    await write({ [HISTORY]: renderSarif(sampleRun) })

    const exported = await cli("table", "--output", join(root, "out/review.csv"), HISTORY)
    const csv = await readFile(join(root, "out/review.csv"), "utf8")

    expect(exported).toStrictEqual({ exitCode: 0, output: { ok: true, resultFile: HISTORY, output: "out/review.csv", rows: 1 } })
    expect(csv.split("\r\n")[1]).toContain('"src/app/main.c","42"')
  })
})

describe("mainのfindingsとreply", () => {
  const HISTORY = ".review-history/20261213-073503-e688.reviewdesk.sarif"
  const guid = findingGuid(0)

  it("replyで書いた状態と返信を、findingsで読める", async () => {
    await write({ [HISTORY]: renderSarif(sampleRun) })

    const before = await cli("findings", HISTORY)

    const replied = await cli(
      "reply",
      "--finding",
      guid,
      "--author",
      "Copilot",
      "--agent",
      "--state",
      "completed",
      "--message",
      "直した。",
      join(root, HISTORY)
    )

    const after = await cli("findings", HISTORY)

    expect(before).toMatchObject({ exitCode: 0, output: { ok: true, resultFile: HISTORY, open: 1, findings: [{ guid, state: "open" }] } })
    expect(replied).toMatchObject({
      exitCode: 0,
      output: {
        ok: true,
        resultFile: HISTORY,
        open: 0,
        guid,
        reply: { author: { name: "Copilot", kind: "agent" }, message: { text: "直した。" }, state: "completed" }
      }
    })
    expect(after).toMatchObject({
      exitCode: 0,
      output: {
        open: 0,
        findings: [
          {
            state: "completed",
            requiresAction: false,
            replies: [{ author: { name: "Copilot", kind: "agent" }, message: { text: "直した。" }, state: "completed" }]
          }
        ]
      }
    })
    expect(await exists(join(root, `${HISTORY}.tmp`))).toBe(false)
  })

  it("--agentを付けなければ、人の返信として書く", async () => {
    await write({ [HISTORY]: renderSarif(sampleRun) })

    const replied = await cli(
      "reply",
      "--finding",
      guid,
      "--author",
      "tanaka",
      "--state",
      "not_planned",
      "--message",
      "仕様どおり",
      HISTORY
    )

    expect(replied.output).toMatchObject({ reply: { author: { name: "tanaka", kind: "person" }, state: "not_planned" } })
  })

  it("書けない返信と読めない結果ファイルは、終了コード1で理由を返す", async () => {
    await write({ [HISTORY]: renderSarif(sampleRun), "broken.sarif": "{" })

    const results = await Promise.all([
      cli("reply", "--finding", findingGuid(3), "--author", "a", "--message", "m", HISTORY),
      cli("findings", "broken.sarif")
    ])

    expect(results.map(({ exitCode }) => exitCode)).toStrictEqual([1, 1])
    expect(JSON.stringify(results[0].output)).toBe(
      JSON.stringify({ ok: false, error: `${HISTORY}に返信を書けません: guid: 結果ファイルにこの指摘がありません(${findingGuid(3)})` })
    )
    expect(JSON.stringify(results[1].output)).toContain("broken.sarifを結果ファイルとして読めません: ")
  })
})

const RESPONSE_HISTORY = ".review-history/20261213-073503-e688.reviewdesk.sarif"

const replyArgs = ({ kind, action }: ResponseCase): ReadonlyArray<string> => [
  "reply",
  "--finding",
  findingGuid(0),
  "--author",
  RESPONSE_AUTHORS[kind].name,
  ...(kind === "agent" ? ["--agent"] : []),
  ...(ACTION_STATES[action] === undefined ? [] : ["--state", ACTION_STATES[action]]),
  "--message",
  RESPONSE_TEXT,
  RESPONSE_HISTORY
]

describe("mainのreplyと指摘への対応の許可の表", () => {
  it.each(labeled(ALLOWED_CASES))("%sは、許されるので書き、指摘をその返信の状態にする", async (_label, responseCase) => {
    await write({ [RESPONSE_HISTORY]: sarifInState(responseCase.state) })

    const replied = await cli(...replyArgs(responseCase))
    const after = await cli("findings", RESPONSE_HISTORY)

    expect(replied.exitCode).toBe(0)
    expect(after.output).toMatchObject({ findings: [{ state: stateAfter(responseCase) }] })
  })

  it.each(labeled(REFUSED_CASES))("%sは、許されないので終了コード1で理由を返し、結果ファイルを変えない", async (_label, responseCase) => {
    await write({ [RESPONSE_HISTORY]: sarifInState(responseCase.state) })

    const replied = await cli(...replyArgs(responseCase))

    expect(replied).toStrictEqual({
      exitCode: 1,
      output: { ok: false, error: `${RESPONSE_HISTORY}に返信を書けません: ${responseErrorMessage(responseCase.expected)}` }
    })
    expect(await readFile(join(root, RESPONSE_HISTORY), "utf8")).toBe(sarifInState(responseCase.state))
  })
})
