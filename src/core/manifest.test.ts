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
  tool: { name: "swarm-review", version: "0.1.0" },
  criteria: [{ id: "naming", name: "", snapshot: ".work/criteria/naming.md", findings: ".work/findings/naming.json" }]
}

const paths: Manifest = { ...diff, kind: "paths", targets: ["src", "/abs/lib", "../shared"] }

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
    ['".work/criteria/naming.md"', '"snapshot/naming.md"', "criteria[0].snapshot"],
    ['".work/findings/naming.json"', '"../../../x.json"', "criteria[0].findings"]
  ])("消したり読んだりするパスが決まった場所の外なら拒む(%s → %s)", (from, to, path) => {
    const result = parseManifest(renderManifest(diff).replace(from, to))
    assert(!result.ok)
    expect(result.reason.slice(0, path.length + 2)).toBe(`${path}: `)
  })
})

describe("manifest の誤りの場所", () => {
  it("決まった場所の外を指すパスは、場所と値を挙げて拒む", () => {
    expect(parseManifest(renderManifest(diff).replace('".work/criteria/naming.md"', '"snapshot/naming.md"'))).toStrictEqual({
      ok: false,
      reason: "criteria[0].snapshot: .work/criteria/の中を指す相対パスではありません(snapshot/naming.md)"
    })
  })

  const written = json(paths)

  const withCriterion = (field: string, value: unknown) => ({
    ...written,
    criteria: [{ id: "naming", name: "", snapshot: ".work/criteria/naming.md", findings: ".work/findings/naming.json", [field]: value }]
  })

  it.each([
    ["criteria[0].id", withCriterion("id", "")],
    ["criteria[0].name", withCriterion("name", 1)],
    ["runId", { ...written, runId: "" }],
    ["startTime", { ...written, startTime: "" }],
    ["targets", { ...written, targets: "src" }],
    ["targets[0]", { ...written, targets: [1] }],
    ["tool.name", { ...written, tool: { name: "", version: "0.1.0" } }],
    ["tool.version", { ...written, tool: { name: "swarm-review", version: 1 } }]
  ])("%sが壊れていれば、その場所を理由の先頭に書く", (path, broken) => {
    const result = parse(broken)
    assert(!result.ok)
    expect(result.reason.slice(0, path.length + 2)).toBe(`${path}: `)
  })
})
