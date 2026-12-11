import { describe, expect, it } from "vitest"
import { JsonError } from "./json-reader.ts"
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
    expect(parseManifest(renderManifest(manifest))).toStrictEqual(manifest)
    const { diff: _diff, ...folder } = manifest
    expect(
      parseManifest(renderManifest({ ...folder, kind: "folder", files: [{ path: "a.c", snapshot: "snapshot/a.c", encoding: "utf-8" }] }))
    ).toStrictEqual({
      ...folder,
      kind: "folder",
      files: [{ path: "a.c", snapshot: "snapshot/a.c", encoding: "utf-8" }]
    })
  })

  it("壊れた作業状態は場所を挙げて拒む", () => {
    expect(() => parseManifest(renderManifest(manifest).replace('"kind": "diff"', '"kind": "other"'))).toThrow(
      "kind: file、folder、diffのどれでもありません"
    )
    expect(() => parseManifest("[]")).toThrow(JsonError)
  })
})
