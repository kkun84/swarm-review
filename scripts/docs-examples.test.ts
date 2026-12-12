import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { assert, describe, expect, it } from "vitest"
import { parseDiffSpec } from "../src/core/diff-spec.ts"
import { parseFindings } from "../src/core/findings.ts"
import { parseManifest } from "../src/core/manifest.ts"
import { parseSarif } from "../src/core/parse-run.ts"

const REPO_ROOT = resolve(import.meta.dirname, "..")

const jsonBlockAfter = (path: string, heading: string): string => {
  const text = readFileSync(resolve(REPO_ROOT, path), "utf8")
  const section = text.slice(text.indexOf(heading))
  const start = section.indexOf("```json\n")

  return start === -1 ? "" : section.slice(start + "```json\n".length, section.indexOf("\n```", start))
}

const CRITERION = { id: "naming", name: "命名", snapshot: ".work/criteria/naming.md", findings: ".work/findings/naming.json" }

const manifest = parseManifest(
  JSON.stringify({
    runId: "20261211T081300Z-0001",
    kind: "diff",
    startTime: "2026-12-11T08:13:00.000Z",
    tool: { name: "swarm-review", version: "0.1.0" },
    criteria: [CRITERION]
  })
)

describe("文書の例", () => {
  it("docs/review-run-format.mdのresults.sarifの例を、読み手が開ける", () => {
    expect(parseSarif(jsonBlockAfter("docs/review-run-format.md", "## results.sarifの例"))).toMatchObject({ ok: true })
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
    const example = jsonBlockAfter("skills/swarm-review/SKILL.md", "指摘ファイルの形式").replace('"<criteria[].id>"', `"${CRITERION.id}"`)
    assert(manifest.ok)
    expect(parseFindings(manifest.manifest, CRITERION, example)).toMatchObject({ ok: true })
  })

  it("SKILL.mdの変更の一覧の例を、finishが受け付ける", () => {
    expect(
      parseDiffSpec(
        jsonBlockAfter("skills/swarm-review/SKILL.md", "`diffFile`に、次の形のJSONを書く"),
        ".review-history/20261211T081300Z-3fa9/.work"
      )
    ).toMatchObject({ ok: true })
  })
})
