import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Result } from "effect"
import { assert, describe, expect, it } from "vitest"
import { parseDiffSpec } from "../src/core/diff-spec.ts"
import { parseFindings } from "../src/core/findings.ts"
import { isObject, parseJson } from "../src/core/json-reader.ts"
import { parseManifest } from "../src/core/manifest.ts"
import { parseSarif } from "../src/core/parse-run.ts"
import { parseCriterionFile } from "../src/services/read-criteria.ts"

const REPO_ROOT = resolve(import.meta.dirname, "..")

const blockAfter = (path: string, heading: string, language: string): string => {
  const text = readFileSync(resolve(REPO_ROOT, path), "utf8")
  const section = text.slice(text.indexOf(heading))
  const fence = `\`\`\`${language}\n`
  const start = section.indexOf(fence)

  return start === -1 ? "" : section.slice(start + fence.length, section.indexOf("\n```", start))
}

const withResult = (logText: string, resultText: string): string => {
  const log = Result.getOrThrow(parseJson(logText, "log"))
  const result = Result.getOrThrow(parseJson(resultText, "result"))
  const runs = isObject(log) && Array.isArray(log["runs"]) ? log["runs"] : []
  const run = isObject(runs[0]) ? runs[0] : {}

  return JSON.stringify({ ...(isObject(log) ? log : {}), runs: [{ ...run, results: [result] }] })
}

const jsonBlockAfter = (path: string, heading: string): string => blockAfter(path, heading, "json")

const CRITERION = { id: "naming", shortDescription: "命名", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl" }

const manifest = parseManifest(
  JSON.stringify({
    runId: "2026-12-11_08-13-00_0001",
    kind: "diff",
    startTime: "2026-12-11T08:13:00.000Z",
    historyFolder: ".review-history",
    criteriaFolder: "review-criteria",
    tool: { name: "reviewdesk", version: "0.1.0" },
    criteria: [CRITERION]
  })
)

describe("文書の例", () => {
  it("docs/review-run-format.mdの結果ファイルの例を、読み手が開ける", () => {
    expect(parseSarif(jsonBlockAfter("docs/review-run-format.md", "## 結果ファイルの例"))).toMatchObject({
      ok: true,
      run: {
        guid: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
        rules: [
          { id: "naming", shortDescription: "命名規則" },
          { id: "security/input", shortDescription: "入力検証" }
        ],
        criteria: { folder: "review-criteria", unfinished: ["security/input"] },
        targets: [
          { path: "README.md", directory: false },
          { path: "src/app", directory: true }
        ],
        files: ["README.md", "src/app/main.c", "src/app/util.c"]
      }
    })
  })

  it("docs/review-run-format.mdの返信と状態の例を、結果ファイルの例の指摘に置くと、読み手が開ける", () => {
    const parsed = parseSarif(
      withResult(
        jsonBlockAfter("docs/review-run-format.md", "## 結果ファイルの例"),
        jsonBlockAfter("docs/review-run-format.md", "## 返信と状態")
      )
    )

    assert(parsed.ok)

    expect(parsed.run.findings.map((finding) => finding.replies.map((reply) => [reply.id, reply.action]))).toStrictEqual([
      [
        ["9b2d6c1e-3f4a-4b5c-8d6e-7f8091a2b3c4", "complete"],
        ["1c3e5a7b-9d2f-4e6a-b8c0-d2e4f6a8b0c2", "dismiss"]
      ]
    ])
  })

  it("READMEの観点ファイルの例を、beginが受け付ける", () => {
    expect(parseCriterionFile(blockAfter("README.md", "### 観点ファイルの書き方", "markdown"), "naming.md")).toMatchObject({
      success: {
        shortDescription: "命名",
        fullDescription: "変数、関数、引数の名前から、その役割が読み取れるかを見る。",
        helpUri: "https://example.com/review-guide/naming"
      }
    })
  })
})

describe("文書の差分とスキルの例", () => {
  it("docs/review-run-format.mdの差分の例を、読み手が開ける", () => {
    expect(parseSarif(jsonBlockAfter("docs/review-run-format.md", "## 差分のレビュー"))).toMatchObject({
      ok: true,
      run: {
        kind: "diff",
        diff: {
          changes: [
            { status: "added", before: null, after: "src/added.c" },
            { status: "deleted", before: "src/gone.c", after: null },
            { status: "renamed", before: "src/old.c", after: "src/new name.c" },
            { status: "modified", before: "src/util.c", after: "src/util.c" }
          ],
          pairs: [
            { status: "renamed", before: 2, after: 0 },
            { status: "modified", before: 3, after: 1 }
          ]
        }
      }
    })
  })

  it("SKILL.mdの指摘ファイルの例を、finishが受け付ける", () => {
    const example = blockAfter("skills/swarm-review/SKILL.md", "指摘ファイルの形式", "jsonl")
    assert(manifest.ok)
    expect(parseFindings(manifest.manifest, CRITERION, example)).toMatchObject({
      ok: true,
      findings: [
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ fix: { description: "tmpの宣言を消す", lines: [] } }),
        expect.objectContaining({ fix: { description: "名前をcountにする", lines: ["  int count = 0;"] } })
      ]
    })
  })

  it("SKILL.mdの変更の一覧の例を、finishが受け付ける", () => {
    expect(
      parseDiffSpec(jsonBlockAfter("skills/swarm-review/SKILL.md", "`changesFile`に、次の形のJSONを書く"), "/tmp/reviewdesk-1")
    ).toMatchObject({ ok: true })
  })
})

describe("文書の修正案の例", () => {
  it("docs/review-run-format.mdの修正案の例を、結果ファイルの例の指摘に置くと、読み手が開ける", () => {
    const parsed = parseSarif(
      withResult(
        jsonBlockAfter("docs/review-run-format.md", "## 結果ファイルの例"),
        jsonBlockAfter("docs/review-run-format.md", "## 修正案")
      )
    )

    assert(parsed.ok)

    expect(parsed.run.findings.map((finding) => finding.fix)).toStrictEqual([
      { description: "役割の分かる名前countにする", lines: ["  int count = 0;", "  return count;"] }
    ])
  })
})
