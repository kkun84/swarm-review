import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest"
import { parseSarif } from "../../core/parse-run.ts"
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
  root = await mkdtemp(join(tmpdir(), "swarm-review-cli-"))
  await write({ "rc/naming.md": "# 命名\n", "src/a.c": "int a;\n" })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("main", () => {
  it("引数の誤りも、JSONのok: falseと終了コード2で返す", async () => {
    const cases = [["begin", "--bogus"], ["begin", "src"], ["begin", "--criteria", "rc", "--diff", "v1"], ["finish"], ["nope"]]
    const results = await Promise.all(cases.map((argv) => cli(...argv)))

    for (const result of results) {
      expect(result.exitCode).toBe(2)
      expect(result.output).toMatchObject({ ok: false })
      expect(JSON.stringify(result.output)).toContain("使い方:")
    }
  })

  it("ワークスペース全体(.)をレビューした実行は、読み手が読め、作業フォルダは消える", async () => {
    await write({ ".review-history/20261210T000000Z-0000.sarif": "{}" })
    const started = await begun("--criteria", "rc", ".")
    expect(started.output).toMatchObject({ ok: true, kind: "paths", targets: [""] })
    expect(started.workDirectory.startsWith(tmpdir())).toBe(true)
    expect(started.output.criteria).toStrictEqual([
      { id: "naming", name: "命名", file: join(started.workDirectory, "criteria/naming.md"), findings: started.findings }
    ])
    await writeFile(started.findings, `${JSON.stringify({ file: "src/a.c", startLine: 1, message: "m" })}\n`)
    const finished = await cli("finish", started.workDirectory)
    expect(finished).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
    assert("resultFile" in finished.output)
    expect(finished.output.resultFile).toMatch(/^\.review-history\/\d{8}T\d{6}Z-[0-9a-f]{4}\.sarif$/u)
    expect(parseSarif(await readFile(join(root, finished.output.resultFile), "utf8")).ok).toBe(true)
    expect(await exists(started.workDirectory)).toBe(false)
  })

  it("差分では、beginが示したフォルダに取り出した変更前のリビジョンと比べられる", async () => {
    const started = await begun("--criteria", "rc", "--diff")
    const { workDirectory } = started
    expect(started.output).toMatchObject({
      ok: true,
      kind: "diff",
      beforeDirectory: join(workDirectory, "before"),
      afterDirectory: join(workDirectory, "after"),
      diffFile: join(workDirectory, "diff.json")
    })
    await mkdir(join(workDirectory, "before"))
    await writeFile(join(workDirectory, "before/a.c"), "int b;\n")
    await writeFile(
      join(workDirectory, "diff.json"),
      JSON.stringify({
        before: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d", label: "main" },
        after: { workingTree: "src", label: "作業ツリー" },
        changes: [{ status: "modified", before: "a.c", after: "a.c" }]
      })
    )
    await writeFile(started.findings, `${JSON.stringify({ file: "a.c", startLine: 1, message: "m" })}\n`)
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

describe("main の絶対パス", () => {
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
