import { differs, pass } from "@tanstack/oracles"
import * as fc from "fast-check"
import { assert, describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { assemble, planSnapshots, type Subject } from "./assemble.ts"
import type { DiffChange } from "./diff-spec.ts"
import type { FindingDraft } from "./findings.ts"
import type { Manifest } from "./manifest.ts"

const STATUSES = ["added", "deleted", "modified", "renamed"] as const

interface RawDiff {
  readonly changes: ReadonlyArray<(typeof STATUSES)[number]>
  readonly findings: ReadonlyArray<{ readonly file: number }>
}

const rawDiff: fc.Arbitrary<RawDiff> = fc.record({
  changes: fc.array(fc.constantFrom(...STATUSES), { minLength: 1, maxLength: 4 }),
  findings: fc.array(fc.record({ file: fc.nat(5) }), { maxLength: 5 })
})

const pathsOf = (status: (typeof STATUSES)[number], at: number): DiffChange => {
  if (status === "added") return { status, before: null, after: `f${at}.c` }

  if (status === "deleted") return { status, before: `f${at}.c`, after: null }

  return { status, before: status === "renamed" ? `old${at}.c` : `f${at}.c`, after: `f${at}.c` }
}

interface Case {
  readonly subject: Subject
  readonly drafts: ReadonlyArray<FindingDraft>
}

const toCase = (raw: RawDiff): Case => {
  const changes = raw.changes.map((status, at) => pathsOf(status, at))

  return {
    subject: {
      kind: "diff",
      spec: {
        before: { label: "main", revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" } },
        after: { workingTree: "v2" },
        folders: { before: "v1", after: "v2" },
        changes
      }
    },
    drafts: raw.findings.map((finding, at) => ({
      criterionId: "naming",
      level: "warning",
      message: "m",
      location: { side: "after", path: `f${finding.file}.c` },
      region: { startLine: 1 },
      source: `findings[${at}]`
    }))
  }
}

const keptModel = ({ subject, drafts }: Case): ReadonlyArray<string> => {
  const changes = subject.kind === "diff" ? subject.spec.changes : []
  const kept = new Set<string>()

  for (const draft of drafts) {
    kept.add(`snapshot/after/${draft.location.path}`)
    const change = changes.find((candidate) => candidate.after === draft.location.path)

    for (const pairSide of ["before", "after"] as const) {
      const path = change?.[pairSide]

      if (path !== undefined && path !== null) kept.add(`snapshot/${pairSide}/${path}`)
    }
  }

  return [...kept].toSorted()
}

oracleProperty(
  {
    id: "assemble/kept-snapshots",
    law: {
      statement:
        "指摘が付いたファイルのスナップショットを残し、そのファイルが変更の一覧にあれば、変更前と変更後の両側を残す。指摘の無いファイルは残さない",
      authority: "docs/review-run-format.md「スナップショット」",
      limits: "パスを指定したレビュー(側の無いもの)と、copiedが同じ変更前のファイルを共有する場合は単体テストで確かめる"
    },
    owns: ["src/core/assemble.ts#planSnapshots"],
    histories: {
      arbitrary: rawDiff,
      runs: 150,
      fixedSeeds: [21],
      states: ["changed-file-finding", "unchanged-file-finding"],
      constructed: [
        {
          name: "変更したファイルの変更後だけに指摘",
          enters: ["changed-file-finding"],
          build: () => ({ changes: ["modified"], findings: [{ file: 0 }] })
        },
        {
          name: "変更していないファイルに指摘",
          enters: ["unchanged-file-finding"],
          build: () => ({ changes: ["modified"], findings: [{ file: 3 }] })
        }
      ]
    },
    resolve: toCase,
    model: keptModel,
    driver: (plan, observe) => {
      const changes = plan.subject.kind === "diff" ? plan.subject.spec.changes : []

      for (const draft of plan.drafts) {
        const touched = changes.some((change) => change.after === draft.location.path)
        observe("reach", touched ? "changed-file-finding" : "unchanged-file-finding")
      }

      observeOutcome(observe, "kept", () => planSnapshots(plan.subject, plan.drafts).needs.map((need) => need.snapshot))
    },
    check: (_plan, observations, expected) =>
      differs("kept", "kept snapshots", observations.find((entry) => entry.checkpoint === "kept")?.value, expected) ?? pass
  },
  [
    {
      name: "指摘のある側だけを残した答え",
      law: "kept snapshots",
      history: { constructed: "変更したファイルの変更後だけに指摘" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "kept" ? { ...entry, value: ["snapshot/after/f0.c"] } : entry))
    },
    {
      name: "変更していないファイルを残さない答え",
      law: "kept snapshots",
      history: { constructed: "変更していないファイルに指摘" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "kept" ? { ...entry, value: [] } : entry))
    }
  ]
)

const manifest: Manifest = {
  runId: "20261211T081300Z-0001",
  kind: "paths",
  startTime: "2026-12-11T08:13:00.000Z",
  historyFolder: ".review-history",
  targets: ["src"],
  tool: { name: "swarm-review", version: "0.1.0" },
  criteria: [{ id: "naming", name: "命名", snapshot: "criteria/naming.md", findings: "findings/naming.jsonl" }]
}

const draft = (location: FindingDraft["location"], source = "findings[0]"): FindingDraft => ({
  criterionId: "naming",
  level: "error",
  message: "m",
  location,
  region: { startLine: 2 },
  source
})

describe("planSnapshots", () => {
  it("パスを指定したレビューでは、指摘のあるファイルを、ワークスペースから読んでスナップショットにする", () => {
    const plan = planSnapshots({ kind: "paths", targets: ["src"] }, [
      draft({ side: undefined, path: "src/b.c" }, "a"),
      draft({ side: undefined, path: "lib/a.c" }, "b"),
      draft({ side: undefined, path: "src/b.c" }, "c")
    ])

    expect(plan).toStrictEqual({
      needs: [
        { location: { side: undefined, path: "lib/a.c" }, file: "lib/a.c", snapshot: "snapshot/lib/a.c", sources: ["b"] },
        { location: { side: undefined, path: "src/b.c" }, file: "src/b.c", snapshot: "snapshot/src/b.c", sources: ["a", "c"] }
      ],
      findingAt: [1, 0, 1],
      pairs: []
    })
  })

  it("差分のレビューでは、状態のフォルダから読み、変更の両側を組にする", () => {
    const subject: Subject = {
      kind: "diff",
      spec: {
        before: { label: "main", revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" } },
        after: { workingTree: "" },
        folders: { before: "base", after: "" },
        changes: [
          { status: "renamed", before: "old.c", after: "new.c" },
          { status: "copied", before: "old.c", after: "copy.c" }
        ]
      }
    }

    const plan = planSnapshots(subject, [draft({ side: "after", path: "new.c" })])
    expect(plan.needs.map((need) => [need.file, need.snapshot, need.sources])).toStrictEqual([
      ["new.c", "snapshot/after/new.c", ["findings[0]", "diff.json: changes[0]"]],
      ["base/old.c", "snapshot/before/old.c", ["diff.json: changes[0]"]]
    ])
    expect(plan.pairs).toStrictEqual([{ status: "renamed", before: 1, after: 0 }])
  })

  it("変更の組を、変更後のファイルの添字の順に並べる", () => {
    const subject: Subject = {
      kind: "diff",
      spec: {
        before: { label: "main", revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" } },
        after: { workingTree: "v2" },
        folders: { before: "v1", after: "v2" },
        changes: [
          { status: "modified", before: "a.c", after: "a.c" },
          { status: "modified", before: "b.c", after: "b.c" }
        ]
      }
    }

    const plan = planSnapshots(subject, [draft({ side: "after", path: "b.c" }), draft({ side: "after", path: "a.c" })])
    expect(plan.pairs).toStrictEqual([
      { status: "modified", before: 2, after: 0 },
      { status: "modified", before: 3, after: 1 }
    ])
  })

  it("copiedの変更後に指摘があれば、コピー元と組にする", () => {
    const subject: Subject = {
      kind: "diff",
      spec: {
        before: { label: "main", revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" } },
        after: { workingTree: "v2" },
        folders: { before: "v1", after: "v2" },
        changes: [
          { status: "modified", before: "a.c", after: "a.c" },
          { status: "copied", before: "a.c", after: "b.c" }
        ]
      }
    }

    const plan = planSnapshots(subject, [draft({ side: "after", path: "b.c" })])
    expect(plan.needs.map((need) => need.snapshot)).toStrictEqual(["snapshot/after/b.c", "snapshot/before/a.c"])
    expect(plan.pairs).toStrictEqual([{ status: "copied", before: 1, after: 0 }])
  })
})

describe("assemble", () => {
  it("読んだスナップショットの中身を結果に入れ、指摘をその添字につなぐ", () => {
    const subject: Subject = { kind: "paths", targets: ["src"] }
    const drafts = [draft({ side: undefined, path: "src/b.c" })]

    const plan = planSnapshots(subject, drafts)

    const run = assemble({
      manifest,
      subject,
      plan,
      snapshots: plan.needs.map((need) => Object.assign({ text: "int main(void);\n" }, need)),
      findings: drafts.map((finding) => Object.assign({ guid: "g0" }, finding)),
      help: new Map([["naming", "# 命名\n"]]),
      endTime: "2026-12-11T08:20:00.000Z",
      missing: ["naming"]
    })

    expect(run).toStrictEqual({
      kind: "paths",
      targets: ["src"],
      tool: manifest.tool,
      startTime: manifest.startTime,
      endTime: "2026-12-11T08:20:00.000Z",
      successful: false,
      criteria: [{ id: "naming", name: "命名", help: "# 命名\n", completed: false }],
      artifacts: [{ side: undefined, path: "src/b.c", contents: "int main(void);\n" }],
      findings: [{ guid: "g0", criterionId: "naming", level: "error", message: "m", artifactIndex: 0, region: { startLine: 2 } }]
    })
  })

  it("差分のレビューでは、状態と組を結果に書く", () => {
    const subject: Subject = {
      kind: "diff",
      spec: {
        before: { label: "main", revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" } },
        after: { workingTree: "v2" },
        folders: { before: "v1", after: "v2" },
        changes: [{ status: "added", before: null, after: "n.c" }]
      }
    }

    const drafts = [draft({ side: "after", path: "n.c" })]

    const plan = planSnapshots(subject, drafts)

    const run = assemble({
      manifest: { ...manifest, kind: "diff" },
      subject,
      plan,
      snapshots: plan.needs.map((need) => Object.assign({ text: "" }, need)),
      findings: drafts.map((finding) => Object.assign({ guid: "g0" }, finding)),
      help: new Map(),
      endTime: "2026-12-11T08:20:00.000Z",
      missing: []
    })

    expect(run).toMatchObject({
      kind: "diff",
      successful: true,
      diff: {
        before: { label: "main", revision: { repositoryUri: "https://github.com/example/app.git", revisionId: "a1b2c3d" } },
        after: { workingTree: "v2" },
        pairs: [{ status: "added", before: null, after: 0 }]
      }
    })
    assert(run.kind === "diff")
    expect(Object.keys(run.diff)).toStrictEqual(["before", "after", "pairs"])
  })
})
