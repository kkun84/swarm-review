import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest"
import { isObject } from "../../core/json-reader.ts"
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
  if (typeof output !== "object" || output === null || !("runDirectory" in output) || typeof output.runDirectory !== "string") {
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
    const cases = [
      ["begin", "--bogus"],
      ["begin", "src"],
      ["begin", "--criteria", "rc", "--diff", "v1"],
      ["begin", "--criteria", "rc", "--encoding", "shift_jis", "src"],
      ["finish"],
      ["nope"]
    ]
    const results = await Promise.all(cases.map((argv) => cli(...argv)))
    for (const result of results) {
      expect(result.exitCode).toBe(2)
      assert(isObject(result.output))
      expect(result.output["ok"]).toBe(false)
      expect(String(result.output["error"])).toContain("使い方:")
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

  it("差分では、作業ディレクトリの外に取り出した状態と比べられる", async () => {
    const outside = await mkdtemp(join(tmpdir(), "swarm-review-before-"))
    try {
      await writeFile(join(outside, "a.c"), "int b;\n")
      const started = await begun("--criteria", "rc", "--diff")
      expect(started.output).toMatchObject({
        ok: true,
        kind: "diff",
        workDirectory: `${started.runDirectory}/.work`,
        diffFile: `${started.runDirectory}/.work/diff.json`
      })
      await write({
        [`${started.runDirectory}/.work/diff.json`]: JSON.stringify({
          before: { path: relative(root, outside), label: "main" },
          after: { path: "src", label: "作業ツリー" },
          changes: [{ status: "modified", before: "a.c", after: "a.c" }]
        }),
        [`${started.runDirectory}/.work/findings/naming.json`]: JSON.stringify({
          criterion: "naming",
          findings: [{ file: "a.c", side: "before", startLine: 1, message: "m" }]
        })
      })
      expect(await cli("finish", started.runDirectory)).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
      expect(await readFile(join(root, started.runDirectory, "snapshot/before/a.c"), "utf8")).toBe("int b;\n")
      expect(await readFile(join(root, started.runDirectory, "snapshot/after/a.c"), "utf8")).toBe("int a;\n")
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })
})

describe("main のワークスペースの外", () => {
  it("ワークスペースの外のファイルを相対パスでレビューし、外のファイルにも指摘を付けられる", async () => {
    const outside = await mkdtemp(join(tmpdir(), "swarm-review-lib-"))
    try {
      await writeFile(join(outside, "lib.c"), "int lib;\n")
      const started = await begun("--criteria", "rc", outside)
      const target = relative(root, outside).replaceAll("\\", "/")
      expect(started.output).toMatchObject({ ok: true, kind: "paths", targets: [target] })
      await writeFile(
        join(root, started.runDirectory, ".work/findings/naming.json"),
        JSON.stringify({ criterion: "naming", findings: [{ file: `${target}/lib.c`, startLine: 1, message: "m" }] })
      )
      expect(await cli("finish", started.runDirectory)).toMatchObject({ exitCode: 0, output: { ok: true, findings: 1 } })
      const parsed = parseSarif(await readFile(join(root, started.runDirectory, "results.sarif"), "utf8"))
      assert(parsed.ok)
      const [artifact] = parsed.run.artifacts
      assert(artifact !== undefined)
      expect(artifact.originalPath).toBe(`${target}/lib.c`)
      expect(artifact.uri).toBe(`snapshot/${target.replaceAll("..", "@parent")}/lib.c`)
      expect(await readFile(join(root, started.runDirectory, artifact.uri), "utf8")).toBe("int lib;\n")
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it("finishは実行ディレクトリを絶対パスでも受け取り、フォルダへの指摘を場所とともに挙げる", async () => {
    const started = await begun("--criteria", "rc", "src")
    const findings = join(root, started.runDirectory, ".work/findings/naming.json")
    await writeFile(findings, JSON.stringify({ criterion: "naming", findings: [{ file: "src", startLine: 1, message: "m" }] }))
    const rejected = await cli("finish", join(root, started.runDirectory))
    expect(rejected.exitCode).toBe(1)
    assert(isObject(rejected.output))
    expect(String(rejected.output["error"])).toContain(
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
