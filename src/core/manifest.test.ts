import { assert, describe, expect, it } from "vitest"
import { isObject } from "./json-reader.ts"
import { parseManifest, renderManifest, type Manifest } from "./manifest.ts"

const json = (value: Manifest): Readonly<Record<string, unknown>> => {
  const parsed: unknown = JSON.parse(renderManifest(value))

  return isObject(parsed) ? parsed : {}
}

const parse = (value: unknown) => parseManifest(JSON.stringify(value))

const manifest: Manifest = {
  runId: "20261211T081300Z-0001",
  kind: "diff",
  startTime: "2026-12-11T08:13:00.000Z",
  targets: ["v1", "v2"],
  tool: { name: "swarm-review", version: "0.1.0" },
  criteria: [{ id: "naming", name: "", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json" }],
  files: [{ path: "a.c", snapshot: "snapshot/before/a.c", encoding: "utf-8", side: "before" }],
  diff: { before: "v1", after: "v2", pairs: [{ path: "a.c", status: "deleted", before: 0, after: null }] }
}

const { diff: _diff, ...record } = manifest
const folder: Manifest = { ...record, kind: "folder", files: [{ path: "a.c", snapshot: "snapshot/a.c", encoding: "utf-8" }] }

describe("manifest", () => {
  it("書いた作業状態を読み戻せる", () => {
    expect(parseManifest(renderManifest(manifest))).toStrictEqual({ ok: true, manifest })
    expect(parseManifest(renderManifest(folder))).toStrictEqual({ ok: true, manifest: folder })
  })

  it("差分の対応はパスと状態だけを書き、読む時にfilesの添字へ解決する", () => {
    expect(json(manifest)["diff"]).toStrictEqual({ before: "v1", after: "v2", pairs: [{ path: "a.c", status: "deleted" }] })
  })

  it("レビューの種類と合わない作業状態を拒む", () => {
    expect(parse({ ...json(folder), diff: json(manifest)["diff"] })).toStrictEqual({
      ok: false,
      reason: "diff: 差分のレビューでだけ書けます"
    })
    expect(parse({ ...json(folder), files: [{ path: "a.c", snapshot: "snapshot/a.c", encoding: "utf-8", side: "before" }] })).toStrictEqual(
      {
        ok: false,
        reason: "files[0].side: 差分のレビューでだけ書けます"
      }
    )
    expect(parse({ ...json(manifest), files: [{ path: "a.c", snapshot: "snapshot/before/a.c", encoding: "utf-8" }] })).toStrictEqual({
      ok: false,
      reason: "files[0].side: 差分のレビューでは必要です"
    })
    expect(parse({ ...json(manifest), diff: undefined })).toStrictEqual({ ok: false, reason: "diff: オブジェクトではありません" })
  })

  it.each([
    ["modified", "statusがmodifiedなのに、filesの変更前と変更後のファイルと合いません"],
    ["added", "statusがaddedなのに、filesの変更前と変更後のファイルと合いません"]
  ])("差分の状態(%s)がfilesの変更前と変更後と合わなければ拒む", (status, reason) => {
    const broken = { ...json(manifest), diff: { before: "v1", after: "v2", pairs: [{ path: "a.c", status }] } }
    expect(parse(broken)).toStrictEqual({ ok: false, reason: `diff.pairs[0]: ${reason}` })
  })

  it("壊れた作業状態は場所を挙げて拒む", () => {
    expect(parseManifest(renderManifest(manifest).replace('"kind": "diff"', '"kind": "other"'))).toStrictEqual({
      ok: false,
      reason: "kind: file、folder、diffのどれでもありません"
    })
    expect(parseManifest("[]")).toMatchObject({ ok: false })
  })

  it.each([
    ['"snapshot/before/a.c"', '"../../src"', "files[0].snapshot"],
    ['"snapshot/before/a.c"', '"criteria/a.c"', "files[0].snapshot"],
    ['"criteria/naming.md"', '"snapshot/naming.md"', "criteria[0].snapshot"],
    ['".work/findings/naming.json"', '"../../../x.json"', "criteria[0].findings"]
  ])("消したり読んだりするパスが決まった場所の外なら拒む(%s → %s)", (from, to, path) => {
    const result = parseManifest(renderManifest(manifest).replace(from, to))
    assert(!result.ok)
    expect(result.reason.slice(0, path.length + 2)).toBe(`${path}: `)
  })
})

describe("manifest の誤りの場所", () => {
  it("決まった場所の外を指すパスは、場所と値を挙げて拒む", () => {
    expect(parseManifest(renderManifest(manifest).replace('"criteria/naming.md"', '"snapshot/naming.md"'))).toStrictEqual({
      ok: false,
      reason: "criteria[0].snapshot: criteria/の中を指す相対パスではありません(snapshot/naming.md)"
    })
  })

  const written = json(manifest)

  const withFile = (field: string, value: unknown) => ({
    ...written,
    files: [{ path: "a.c", snapshot: "snapshot/before/a.c", encoding: "utf-8", side: "before", [field]: value }]
  })

  const withCriterion = (field: string, value: unknown) => ({
    ...written,
    criteria: [{ id: "naming", name: "", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json", [field]: value }]
  })

  const withDiff = (value: Readonly<Record<string, unknown>>) => ({
    ...written,
    diff: { before: "v1", after: "v2", pairs: [{ path: "a.c", status: "deleted" }], ...value }
  })

  it.each([
    ["files[0].path", withFile("path", "")],
    ["files[0].encoding", withFile("encoding", "")],
    ["files[0].side", withFile("side", "middle")],
    ["criteria[0].id", withCriterion("id", "")],
    ["criteria[0].name", withCriterion("name", 1)],
    ["diff.before", withDiff({ before: "" })],
    ["diff.after", withDiff({ after: "" })],
    ["diff.pairs[0].path", withDiff({ pairs: [{ path: "", status: "deleted" }] })],
    ["diff.pairs[0].status", withDiff({ pairs: [{ path: "a.c", status: "renamed" }] })],
    ["runId", { ...written, runId: "" }],
    ["startTime", { ...written, startTime: "" }],
    ["targets", { ...written, targets: "src" }],
    ["tool.name", { ...written, tool: { name: "", version: "0.1.0" } }],
    ["tool.version", { ...written, tool: { name: "swarm-review", version: 1 } }]
  ])("%sが壊れていれば、その場所を理由の先頭に書く", (path, broken) => {
    const result = parse(broken)
    assert(!result.ok)
    expect(result.reason.slice(0, path.length + 2)).toBe(`${path}: `)
  })
})
