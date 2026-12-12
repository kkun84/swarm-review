import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { assert, describe, expect, it } from "vitest"
import { parseDiffSpec } from "../src/core/diff-spec.ts"
import { parseFindings } from "../src/core/findings.ts"
import { parseManifest } from "../src/core/manifest.ts"
import { parseSarif } from "../src/core/parse-run.ts"

const REPO_ROOT = resolve(import.meta.dirname, "..")

const blockAfter = (path: string, heading: string, language: string): string => {
  const text = readFileSync(resolve(REPO_ROOT, path), "utf8")
  const section = text.slice(text.indexOf(heading))
  const fence = `\`\`\`${language}\n`
  const start = section.indexOf(fence)

  return start === -1 ? "" : section.slice(start + fence.length, section.indexOf("\n```", start))
}

const jsonBlockAfter = (path: string, heading: string): string => blockAfter(path, heading, "json")

const CRITERION = { id: "naming", name: "命名", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl" }

const manifest = parseManifest(
  JSON.stringify({
    runId: "20261211T081300Z-0001",
    kind: "diff",
    startTime: "2026-12-11T08:13:00.000Z",
    historyFolder: ".review-history",
    tool: { name: "swarm-review", version: "0.1.0" },
    criteria: [CRITERION]
  })
)

describe("文書の例", () => {
  it("docs/review-run-format.mdの結果ファイルの例を、読み手が開ける", () => {
    expect(parseSarif(jsonBlockAfter("docs/review-run-format.md", "## 結果ファイルの例"))).toMatchObject({
      ok: true,
      run: {
        targets: [
          { path: "README.md", directory: false },
          { path: "src/app", directory: true }
        ]
      }
    })
  })

  it("docs/review-run-format.mdの差分の例を、読み手が開ける", () => {
    expect(parseSarif(jsonBlockAfter("docs/review-run-format.md", "## 差分のレビュー"))).toMatchObject({
      ok: true,
      run: {
        kind: "diff",
        diff: {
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
      findings: [expect.anything(), expect.anything()]
    })
  })

  it("SKILL.mdの変更の一覧の例を、finishが受け付ける", () => {
    expect(
      parseDiffSpec(jsonBlockAfter("skills/swarm-review/SKILL.md", "`diffFile`に、次の形のJSONを書く"), "/tmp/swarm-review-1")
    ).toMatchObject({ ok: true })
  })
})
