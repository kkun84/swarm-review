import { assert, describe, expect, it } from "vitest"
import { isObject } from "./json-reader.ts"
import { parseManifest, renderManifest, type Manifest } from "./manifest.ts"

const json = (value: Manifest): Readonly<Record<string, unknown>> => {
  const parsed: unknown = JSON.parse(renderManifest(value))

  return isObject(parsed) ? parsed : {}
}

const parse = (value: unknown) => parseManifest(JSON.stringify(value))

const diff: Manifest = {
  runId: "20261211T081300Z-0001",
  kind: "diff",
  startTime: "2026-12-11T08:13:00.000Z",
  historyFolder: ".review-history",
  tool: { name: "swarm-review", version: "0.1.0" },
  criteria: [{ id: "naming", name: "", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl" }]
}

const paths: Manifest = {
  ...diff,
  kind: "paths",
  targets: [
    { path: "src", directory: true },
    { path: "/abs/lib", directory: true },
    { path: "../shared/a.c", directory: false }
  ]
}

describe("manifest", () => {
  it("書いた作業状態を読み戻せる", () => {
    expect(parseManifest(renderManifest(diff))).toStrictEqual({ ok: true, manifest: diff })
    expect(parseManifest(renderManifest(paths))).toStrictEqual({ ok: true, manifest: paths })
  })

  it("レビューの種類と合わない作業状態を拒む", () => {
    expect(parse({ ...json(diff), targets: ["src"] })).toStrictEqual({ ok: false, reason: "targets: 差分のレビューでは書けません" })
    expect(parse({ ...json(paths), targets: undefined })).toStrictEqual({ ok: false, reason: "targets: 配列ではありません" })
  })

  it("壊れた作業状態は場所を挙げて拒む", () => {
    expect(parseManifest(renderManifest(diff).replace('"kind": "diff"', '"kind": "folder"'))).toStrictEqual({
      ok: false,
      reason: "kind: paths、diffのどれでもありません"
    })
    expect(parseManifest("[]")).toMatchObject({ ok: false })
  })

  it.each([
    ['"criteria/naming.md"', '"snapshot/naming.md"', "criteria[0].snapshot"],
    ['"findings/naming.jsonl"', '"../../../x.jsonl"', "criteria[0].findings"],
    ['".review-history"', '"../history"', "historyFolder"],
    ['".review-history"', '"/history"', "historyFolder"]
  ])("消したり読んだりするパスが決まった場所の外なら拒む(%s → %s)", (from, to, path) => {
    const result = parseManifest(renderManifest(diff).replace(from, to))
    assert(!result.ok)
    expect(result.reason.slice(0, path.length + 2)).toBe(`${path}: `)
  })
})

describe("manifest の誤りの場所", () => {
  it("決まった場所の外を指すパスは、場所と値を挙げて拒む", () => {
    expect(parseManifest(renderManifest(diff).replace('"criteria/naming.md"', '"snapshot/naming.md"'))).toStrictEqual({
      ok: false,
      reason: "criteria[0].snapshot: criteria/の中を指す相対パスではありません(snapshot/naming.md)"
    })
  })

  it("ワークスペースの外を指す履歴フォルダは、場所と値を挙げて拒む", () => {
    expect(parseManifest(renderManifest(diff).replace('".review-history"', '"../history"'))).toStrictEqual({
      ok: false,
      reason: "historyFolder: ワークスペースの中のフォルダを指す相対パスではありません(../history)"
    })
  })

  const written = json(paths)

  const withCriterion = (field: string, value: unknown) => ({
    ...written,
    criteria: [{ id: "naming", name: "", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl", [field]: value }]
  })

  it.each([
    ["criteria[0].id", withCriterion("id", "")],
    ["criteria[0].name", withCriterion("name", 1)],
    ["runId", { ...written, runId: "" }],
    ["startTime", { ...written, startTime: "" }],
    ["historyFolder", { ...written, historyFolder: "" }],
    ["targets", { ...written, targets: "src" }],
    ["targets[0]", { ...written, targets: [1] }],
    ["targets[0].path", { ...written, targets: [{ directory: true }] }],
    ["targets[0].directory", { ...written, targets: [{ path: "src" }] }],
    ["tool.name", { ...written, tool: { name: "", version: "0.1.0" } }],
    ["tool.version", { ...written, tool: { name: "swarm-review", version: 1 } }]
  ])("%sが壊れていれば、その場所を理由の先頭に書く", (path, broken) => {
    const result = parse(broken)
    assert(!result.ok)
    expect(result.reason.slice(0, path.length + 2)).toBe(`${path}: `)
  })
})
