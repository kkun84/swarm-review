import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest"
import { parseSarif } from "../../core/parse-run.ts"
import { main } from "./cli.ts"

let root = ""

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

  if (!("runDirectory" in output)) {
    throw new TypeError(JSON.stringify(output))
  }

  return { ...result, runDirectory: output.runDirectory, output }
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

  it("ワークスペース全体(.)をレビューした実行は、読み手が読める", async () => {
    await write({ ".review-history/20261210T000000Z-0000/snapshot/x.c": "old\n" })
    const started = await begun("--criteria", "rc", ".")
    expect(started.output).toMatchObject({ ok: true, kind: "paths", targets: [""] })
    await writeFile(
      join(root, started.runDirectory, ".work/findings/naming.json"),
      JSON.stringify({ criterion: "naming", findings: [{ file: "src/a.c", startLine: 1, message: "m" }] })
    )
    expect((await cli("finish", started.runDirectory)).exitCode).toBe(0)
    const parsed = parseSarif(await readFile(join(root, started.runDirectory, "results.sarif"), "utf8"))
    expect(parsed.ok).toBe(true)
  })

  it("差分では、beginが示したフォルダに取り出した変更前のリビジョンと比べられる", async () => {
    const started = await begun("--criteria", "rc", "--diff")
    expect(started.output).toMatchObject({
      ok: true,
      kind: "diff",
      workDirectory: `${started.runDirectory}/.work`,
      beforeDirectory: `${started.runDirectory}/.work/before`,
      afterDirectory: `${started.runDirectory}/.work/after`,
      diffFile: `${started.runDirectory}/.work/diff.json`
    })
    await write({
      [`${started.runDirectory}/.work/before/a.c`]: "int b;\n",
      [`${started.runDirectory}/.work/diff.json`]: JSON.stringify({
        before: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d", label: "main" },
        after: { workingTree: "src", label: "作業ツリー" },
        changes: [{ status: "modified", before: "a.c", after: "a.c" }]
      }),
      [`${started.runDirectory}/.work/findings/naming.json`]: JSON.stringify({
        criterion: "naming",
        findings: [{ file: "a.c", startLine: 1, message: "m" }]
      })
    })
    expect(await cli("finish", started.runDirectory)).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
    const parsed = parseSarif(await readFile(join(root, started.runDirectory, "results.sarif"), "utf8"))
    assert(parsed.ok)
    expect(parsed.run.artifacts.map((artifact) => [artifact.side, artifact.path, artifact.contents])).toStrictEqual([
      ["after", "a.c", "int a;\n"],
      ["before", "a.c", "int b;\n"]
    ])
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

  it("finishは実行ディレクトリを絶対パスでも受け取り、フォルダへの指摘を場所とともに挙げる", async () => {
    const started = await begun("--criteria", "rc", "src")
    const findings = join(root, started.runDirectory, ".work/findings/naming.json")
    await writeFile(findings, JSON.stringify({ criterion: "naming", findings: [{ file: "src", startLine: 1, message: "m" }] }))
    const rejected = await cli("finish", join(root, started.runDirectory))
    expect(rejected).toMatchObject({ exitCode: 1, output: { ok: false } })
    expect(JSON.stringify(rejected.output)).toContain(
      ".work/findings/naming.json: findings[0]: ワークスペースのsrcをファイルとして読めません"
    )
    await writeFile(findings, JSON.stringify({ criterion: "naming", findings: [{ file: "src/a.c", startLine: 1, message: "m" }] }))
    expect(await cli("finish", join(root, started.runDirectory))).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
  })

  it("無い実行ディレクトリのfinishは、終了コード1で理由を返す", async () => {
    const finished = await cli("finish", "../elsewhere")
    expect(finished).toMatchObject({ exitCode: 1, output: { ok: false } })
  })
})
