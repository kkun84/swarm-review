import { differs, pass } from "@tanstack/oracles"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { assemble } from "./assemble.ts"
import type { FindingDraft } from "./findings.ts"
import type { Manifest } from "./manifest.ts"

interface RawDiff {
  readonly files: ReadonlyArray<{
    readonly before: boolean
    readonly after: boolean
    readonly findingsBefore: number
    readonly findingsAfter: number
  }>
}

const rawDiff: fc.Arbitrary<RawDiff> = fc.record({
  files: fc.array(fc.record({ before: fc.boolean(), after: fc.boolean(), findingsBefore: fc.nat(2), findingsAfter: fc.nat(2) }), {
    minLength: 1,
    maxLength: 5
  })
})

interface Plan {
  readonly manifest: Manifest
  readonly findings: ReadonlyArray<FindingDraft>
}

const toPlan = (raw: RawDiff): Plan => {
  const changes = raw.files.map((file, at) => ({
    path: `f${at}.c`,
    before: file.before || !file.after,
    after: file.after,
    findingsBefore: file.findingsBefore,
    findingsAfter: file.findingsAfter
  }))

  const entries = changes.flatMap((file) =>
    [
      { path: file.path, side: "before" as const, count: file.findingsBefore, present: file.before },
      { path: file.path, side: "after" as const, count: file.findingsAfter, present: file.after }
    ].filter((side) => side.present)
  )

  const indexOf = (path: string, side: "before" | "after"): number =>
    entries.findIndex((entry) => entry.path === path && entry.side === side)

  const manifest: Manifest = {
    runId: "20261211T081300Z-0001",
    kind: "diff",
    startTime: "2026-12-11T08:13:00.000Z",
    targets: ["v1", "v2"],
    tool: { name: "swarm-review", version: "0.1.0" },
    criteria: [{ id: "naming", name: "命名", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json" }],
    files: entries.map((entry) => ({
      path: entry.path,
      snapshot: `snapshot/${entry.side}/${entry.path}`,
      encoding: "utf-8",
      side: entry.side
    })),
    diff: {
      before: "v1",
      after: "v2",
      pairs: changes.map((file) =>
        file.after
          ? file.before
            ? { path: file.path, status: "modified", before: indexOf(file.path, "before"), after: indexOf(file.path, "after") }
            : { path: file.path, status: "added", before: null, after: indexOf(file.path, "after") }
          : { path: file.path, status: "deleted", before: indexOf(file.path, "before"), after: null }
      )
    }
  }

  const findings = entries.flatMap((entry, fileIndex) =>
    Array.from({ length: entry.count }, () => ({
      criterionId: "naming",
      level: "warning" as const,
      message: "m",
      fileIndex,
      region: { startLine: 1 }
    }))
  )

  return { manifest, findings }
}

const keptModel = ({ manifest, findings }: Plan): ReadonlyArray<boolean> => {
  const pathsWithFindings = new Set(findings.map((finding) => manifest.files[finding.fileIndex]?.path))

  return manifest.files.map((file) => pathsWithFindings.has(file.path))
}

oracleProperty(
  {
    id: "assemble/kept-snapshots",
    law: {
      statement:
        "差分レビューでは、変更前か変更後のどちらかに指摘があるファイルは両側のスナップショットを残し、指摘の無いファイルのスナップショットは消す",
      authority: "docs/review-run-format.md「差分レビューの追加項目」",
      limits: "ファイル・フォルダのレビュー(側の無いもの)は単体テストで確かめる"
    },
    owns: ["src/core/assemble.ts#assemble"],
    histories: {
      arbitrary: rawDiff,
      runs: 150,
      fixedSeeds: [21],
      states: ["one-side-finding", "no-finding"],
      constructed: [
        {
          name: "変更後だけに指摘",
          enters: ["one-side-finding"],
          build: () => ({ files: [{ before: true, after: true, findingsBefore: 0, findingsAfter: 1 }] })
        },
        {
          name: "指摘なし",
          enters: ["no-finding"],
          build: () => ({ files: [{ before: true, after: true, findingsBefore: 0, findingsAfter: 0 }] })
        }
      ]
    },
    resolve: toPlan,
    model: keptModel,
    driver: (plan, observe) => {
      const byPath = new Map<string, Array<number>>()

      for (const finding of plan.findings) {
        const file = plan.manifest.files[finding.fileIndex]

        if (file !== undefined) byPath.set(file.path, [...(byPath.get(file.path) ?? []), finding.fileIndex])
      }

      for (const [path, indexes] of byPath) {
        const sides = plan.manifest.files.filter((file) => file.path === path).length

        if (sides === 2 && new Set(indexes).size === 1) observe("reach", "one-side-finding")
      }

      if (plan.findings.length === 0) observe("reach", "no-finding")

      const assembled = (): ReturnType<typeof assemble> =>
        assemble({
          manifest: plan.manifest,
          findings: plan.findings.map((finding, at) => ({ ...finding, guid: `g${at}` })),
          endTime: "2026-12-11T08:20:00.000Z",
          missing: []
        })

      observeOutcome(observe, "kept", () => assembled().run.artifacts.map((artifact) => artifact.snapshotStored))
      observeOutcome(observe, "removed", () => assembled().unusedSnapshots)
    },
    check: (plan, observations, expected) => {
      const kept = observations.find((entry) => entry.checkpoint === "kept")?.value
      const removed = observations.find((entry) => entry.checkpoint === "removed")?.value
      const expectedRemoved = plan.manifest.files.filter((_, at) => expected[at] !== true).map((file) => file.snapshot)

      return differs("kept", "kept snapshots", kept, expected) ?? differs("removed", "removed snapshots", removed, expectedRemoved) ?? pass
    }
  },
  [
    {
      name: "指摘のある側だけを残した答え",
      law: "kept snapshots",
      history: { constructed: "変更後だけに指摘" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "kept" ? { ...entry, value: [false, true] } : entry))
    },
    {
      name: "指摘の無いファイルを消さない答え",
      law: "removed snapshots",
      history: { constructed: "指摘なし" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "removed" ? { ...entry, value: [] } : entry))
    }
  ]
)

describe("assemble", () => {
  it("フォルダのレビューでは、指摘のあるファイルだけを残し、guidを順に振る", () => {
    const manifest: Manifest = {
      runId: "20261211T081300Z-0001",
      kind: "folder",
      startTime: "2026-12-11T08:13:00.000Z",
      targets: ["src"],
      tool: { name: "swarm-review", version: "0.1.0" },
      criteria: [{ id: "naming", name: "命名", snapshot: "criteria/naming.md", findings: ".work/findings/naming.json" }],
      files: [
        { path: "src/a.c", snapshot: "snapshot/src/a.c", encoding: "utf-8" },
        { path: "src/b.c", snapshot: "snapshot/src/b.c", encoding: "shift_jis" }
      ]
    }

    const { run, unusedSnapshots } = assemble({
      manifest,
      findings: [{ criterionId: "naming", level: "error", message: "m", fileIndex: 1, region: { startLine: 2 }, guid: "g0" }],
      endTime: "2026-12-11T08:20:00.000Z",
      missing: ["naming"]
    })

    expect(unusedSnapshots).toStrictEqual(["snapshot/src/a.c"])
    expect(run.artifacts.map((artifact) => [artifact.uri, artifact.encoding, artifact.snapshotStored])).toStrictEqual([
      ["snapshot/src/a.c", "utf-8", false],
      ["snapshot/src/b.c", "shift_jis", true]
    ])
    expect(run.findings).toStrictEqual([
      { guid: "g0", criterionId: "naming", level: "error", message: "m", artifactIndex: 1, region: { startLine: 2 } }
    ])
    expect(run).toMatchObject({
      successful: false,
      endTime: "2026-12-11T08:20:00.000Z",
      criteria: [{ id: "naming", name: "命名", snapshot: "criteria/naming.md", completed: false }]
    })
    expect(run.kind).toBe("folder")
    expect("diff" in run).toBe(false)
  })
})
