import { describe, expect, it } from "vitest"
import { parseManifest, renderManifest, type Manifest } from "./manifest.ts"

describe("manifest", () => {
  const manifest: Manifest = {
    runId: "20261211T081300Z-0001",
    kind: "diff",
    startTime: "2026-12-11T08:13:00.000Z",
    targets: ["v1", "v2"],
    tool: { name: "swarm-review", version: "0.1.0" },
    criteria: [{ id: "naming", name: "", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json" }],
    files: [{ path: "a.c", snapshot: "snapshot/before/a.c", encoding: "utf-8", side: "before" }],
    diff: { before: "v1", after: "v2", pairs: [{ path: "a.c", status: "deleted" }] }
  }

  it("書いた作業状態を読み戻せる", () => {
    expect(parseManifest(renderManifest(manifest))).toStrictEqual({ ok: true, manifest })
    const { diff: _diff, ...folder } = manifest
    const files = [{ path: "a.c", snapshot: "snapshot/a.c", encoding: "utf-8" }]
    expect(parseManifest(renderManifest({ ...folder, kind: "folder", files }))).toStrictEqual({
      ok: true,
      manifest: { ...folder, kind: "folder", files }
    })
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
    expect(result.ok ? undefined : result.reason).toMatch(new RegExp(`^${path.replaceAll(/[.[\]]/gu, "\\$&")}: `, "u"))
  })
})
