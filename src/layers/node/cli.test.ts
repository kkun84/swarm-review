import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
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
    const cases = [["begin", "--bogus"], ["begin", "--kind", "x", "--criteria", "rc"], ["begin", "--kind", "file"], ["finish"], ["nope"]]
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
    const started = await begun("--kind", "folder", "--criteria", "rc", ".")
    expect(started.output).toMatchObject({ files: [{ path: "src/a.c", snapshot: `${started.runDirectory}/snapshot/src/a.c` }] })
    await writeFile(join(root, started.runDirectory, ".work/findings/naming.json"), JSON.stringify({ criterion: "naming", findings: [] }))
    expect((await cli("finish", started.runDirectory)).exitCode).toBe(0)
    const parsed = parseSarif(await readFile(join(root, started.runDirectory, "results.sarif"), "utf8"))
    expect(parsed.ok).toBe(true)
  })

  it("ディレクトリへのリンクは辿らずに外す", async () => {
    await symlink(join(root, "rc"), join(root, "src/link"), "dir")
    const started = await begun("--kind", "folder", "--criteria", "rc", "src")
    expect(started.output).toMatchObject({ skipped: [{ path: "src/link", reason: "unsupported" }] })
  })

  it("作業ディレクトリの外は読み書きしない", async () => {
    const results = await Promise.all(
      ["../outside.c", "/etc/hostname"].map((target) => cli("begin", "--kind", "file", "--criteria", "rc", target))
    )
    for (const result of results) {
      expect(result.exitCode).toBe(1)
      assert(isObject(result.output))
      expect(String(result.output["error"])).toContain("相対パスで指定してください")
    }
    const finished = await cli("finish", "../elsewhere")
    expect(finished).toMatchObject({ exitCode: 1, output: { ok: false } })
  })
})
