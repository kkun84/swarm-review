import { differs, pass } from "@tanstack/oracles"
import { Result } from "effect"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { buildManifest, diffChanges, parseTargets, prepareSnapshots, targetLabels, type Collected, type Snapshot } from "./plan-run.ts"

const CONTENTS = ["same", "old", "new", "bin"] as const

type Content = (typeof CONTENTS)[number]

const bytesOf = (content: Content): Uint8Array =>
  content === "bin" ? new Uint8Array([0x89, 0, 1]) : new TextEncoder().encode(`${content}\n`)

interface RawFolders {
  readonly files: ReadonlyArray<{ readonly before: Content | undefined; readonly after: Content | undefined }>
}

const content = fc.option(fc.constantFrom(...CONTENTS), { nil: undefined })

const rawFolders: fc.Arbitrary<RawFolders> = fc.record({
  files: fc.array(fc.record({ before: content, after: content }), { minLength: 1, maxLength: 6 })
})

interface Folders {
  readonly old: ReadonlyMap<string, Uint8Array>
  readonly current: ReadonlyMap<string, Uint8Array>
  readonly expected: ReadonlyArray<readonly [string, string]>
}

const FOLDERS = { before: "v1", after: "v2" }
const REACHED: ReadonlySet<string> = new Set(["added", "deleted", "modified", "binary"])

const expectedOf = (before: Content | undefined, after: Content | undefined): string => {
  if (before === undefined && after === undefined) return "absent"

  if (before === "bin" || after === "bin") return before === after ? "unchanged" : "binary"

  if (before === undefined) return "added"

  if (after === undefined) return "deleted"

  return before === after ? "unchanged" : "modified"
}

const toFolders = (raw: RawFolders): Folders => {
  const entries = raw.files.map((file, at) => ({ path: `f${at}.c`, ...file }))

  const present = (side: "before" | "after") =>
    new Map(entries.flatMap((entry) => (entry[side] === undefined ? [] : [[entry.path, bytesOf(entry[side])] as const])))

  return {
    old: present("before"),
    current: present("after"),
    expected: entries.map((entry) => [entry.path, expectedOf(entry.before, entry.after)] as const)
  }
}

const observed = ({ old, current }: Folders): ReadonlyArray<readonly [string, string]> => {
  const { changes, skipped } = diffChanges(FOLDERS, old, current)

  return [...new Set([...old.keys(), ...current.keys()])].toSorted().map((path) => {
    const change = changes.find((candidate) => candidate.path === path)

    if (change !== undefined) return [path, change.status] as const

    return [path, skipped.some((entry) => entry.path.endsWith(`/${path}`)) ? "binary" : "unchanged"] as const
  })
}

oracleProperty(
  {
    id: "plan-run/diff-changes",
    law: {
      statement:
        "差分では、片側にしか無いファイルは追加か削除、内容が違うファイルは変更とし、同じ内容のファイルは載せない。どちらかの側がバイナリのファイルは対ごと外し、外したと知らせる",
      authority: "skills/swarm-review/SKILL.mdの差分レビューの手順と、docs/review-run-format.md「差分レビューの追加項目」",
      limits: "両側とも同じバイナリのファイルは、内容が同じなので変更なしとして扱う"
    },
    owns: ["src/core/plan-run.ts#diffChanges"],
    histories: {
      arbitrary: rawFolders,
      runs: 150,
      fixedSeeds: [41],
      states: ["added", "deleted", "modified", "binary"],
      constructed: [
        {
          name: "追加と削除と変更",
          enters: ["added", "deleted", "modified"],
          build: () => ({
            files: [
              { before: undefined, after: "new" },
              { before: "old", after: undefined },
              { before: "old", after: "new" }
            ]
          })
        },
        { name: "片側がバイナリ", enters: ["binary"], build: () => ({ files: [{ before: "old", after: "bin" }] }) }
      ]
    },
    resolve: toFolders,
    model: (folders) => folders.expected.filter(([, status]) => status !== "absent"),
    driver: (folders, observe) => {
      for (const [, status] of folders.expected) {
        if (REACHED.has(status)) observe("reach", status)
      }

      observeOutcome(observe, "changes", () => observed(folders))
    },
    check: (_folders, observations, expected) =>
      differs("changes", "status per file", observations.find((entry) => entry.checkpoint === "changes")?.value, expected) ?? pass
  },
  [
    {
      name: "バイナリを外さない答え",
      law: "status per file",
      history: { constructed: "片側がバイナリ" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "changes" ? { ...entry, value: [["f0.c", "modified"]] } : entry))
    },
    {
      name: "削除を追加とする答え",
      law: "status per file",
      history: { constructed: "追加と削除と変更" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "changes"
            ? {
                ...entry,
                value: [
                  ["f0.c", "added"],
                  ["f1.c", "added"],
                  ["f2.c", "modified"]
                ]
              }
            : entry
        )
    }
  ]
)

interface LayoutCheck {
  readonly everyFileOnce: boolean
  readonly sidesMatch: boolean
}

const layoutOf = ({ old, current }: Folders): LayoutCheck | string => {
  const { changes, skipped } = diffChanges(FOLDERS, old, current)

  return Result.match(prepareSnapshots({ kind: "diff", ...FOLDERS, changes, skipped }), {
    onFailure: (error) => error.kind,
    onSuccess: ({ layout }) => {
      if (layout.kind !== "diff") return "not diff"

      const referenced = layout.diff.pairs.flatMap((pair) =>
        (
          [
            ["before", pair.before],
            ["after", pair.after]
          ] as const
        ).flatMap(([side, at]) => (at === null ? [] : [{ side, at, path: pair.path }]))
      )

      return {
        everyFileOnce:
          referenced
            .map(({ at }) => at)
            .toSorted((left, right) => left - right)
            .join() === layout.files.map((_, at) => at).join(),
        sidesMatch: referenced.every(({ side, at, path }) => layout.files[at]?.side === side && layout.files[at].path === path)
      }
    }
  })
}

oracleProperty(
  {
    id: "plan-run/diff-layout",
    law: {
      statement: "差分の作業状態では、変更前と変更後の対応が、同じパスで側の合うfilesの要素をちょうど1回ずつ指す",
      authority: "docs/review-run-format.md「差分レビューの追加項目」のpairsとartifactsの対応",
      limits: "テキストが1つも無い差分は、作業状態を作らずに拒むので対象にしない"
    },
    owns: ["src/core/plan-run.ts#prepareSnapshots"],
    histories: {
      arbitrary: rawFolders,
      runs: 150,
      fixedSeeds: [43],
      states: ["laid-out"],
      constructed: [
        {
          name: "追加と削除と変更",
          enters: ["laid-out"],
          build: () => ({
            files: [
              { before: undefined, after: "new" },
              { before: "old", after: undefined },
              { before: "old", after: "new" }
            ]
          })
        }
      ]
    },
    resolve: toFolders,
    model: (folders) =>
      folders.expected.some(([, status]) => status === "added" || status === "deleted" || status === "modified")
        ? { everyFileOnce: true, sidesMatch: true }
        : "NoText",
    driver: (folders, observe) => {
      if (folders.expected.some(([, status]) => status === "modified")) observe("reach", "laid-out")
      observeOutcome(observe, "layout", () => layoutOf(folders))
    },
    check: (_folders, observations, expected) =>
      differs("layout", "pairs point at files", observations.find((entry) => entry.checkpoint === "layout")?.value, expected) ?? pass
  },
  [
    {
      name: "側を取り違えた答え",
      law: "pairs point at files",
      history: { constructed: "追加と削除と変更" },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "layout" ? { ...entry, value: { everyFileOnce: true, sidesMatch: false } } : entry))
    }
  ]
)

const snapshot = (path: string, bytes: Uint8Array): Snapshot => ({ path, original: path, snapshot: `snapshot/${path}`, bytes })
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)
const SJIS = new Uint8Array([0x82, 0xa0, 0x0a])

describe("parseTargets", () => {
  it("レビューの種類ごとに対象を解釈し、パスを整える", () => {
    expect(parseTargets("file", ["./src/a.c", "src/a.c", "b.c"])).toStrictEqual(Result.succeed({ kind: "file", files: ["src/a.c", "b.c"] }))
    expect(parseTargets("folder", ["."])).toStrictEqual(Result.succeed({ kind: "folder", folder: "" }))
    expect(parseTargets("diff", ["v1/", "./v2"])).toStrictEqual(Result.succeed({ kind: "diff", before: "v1", after: "v2" }))
  })

  it.each([
    ["file", [], "レビューするファイルを1つ以上指定してください"],
    ["file", ["a.c", "../x"], "ワークスペースの中のファイルを相対パスで指定してください(../x)"],
    ["folder", [], "フォルダのレビューでは、フォルダを1つだけ指定してください"],
    ["folder", ["a", "b"], "フォルダのレビューでは、フォルダを1つだけ指定してください"],
    ["folder", ["/etc"], "ワークスペースの中のフォルダを相対パスで指定してください(/etc)"],
    ["diff", ["v1"], "差分のレビューでは、変更前と変更後のフォルダを順に指定してください"],
    ["diff", ["v1", "v2", "v3"], "差分のレビューでは、変更前と変更後のフォルダを順に指定してください"],
    ["diff", ["v1", "."], "ワークスペースの中のフォルダを相対パスで指定してください()"],
    ["diff", ["v1", "./v1/"], "変更前と変更後に同じフォルダが指定されています"]
  ] as const)("%s %j は %s で拒む", (kind, targets, reason) => {
    expect(parseTargets(kind, targets)).toStrictEqual(Result.fail(reason))
  })

  it("作業状態に書く対象の名前は、ワークスペースの直下を.にする", () => {
    expect(targetLabels({ kind: "folder", folder: "" })).toStrictEqual(["."])
    expect(targetLabels({ kind: "folder", folder: "src" })).toStrictEqual(["src"])
    expect(targetLabels({ kind: "file", files: ["a.c", "b.c"] })).toStrictEqual(["a.c", "b.c"])
    expect(targetLabels({ kind: "diff", before: "v1", after: "v2" })).toStrictEqual(["v1", "v2"])
  })
})

const folder = (snapshots: ReadonlyArray<Snapshot>): Collected => ({ kind: "folder", snapshots, skipped: [] })

describe("prepareSnapshots", () => {
  it("バイナリを外して知らせ、外したものと読めなかったものを名前の順に並べる", () => {
    const collected: Collected = {
      kind: "folder",
      snapshots: [snapshot("b.png", new Uint8Array([0])), snapshot("c.c", utf8("x"))],
      skipped: [
        { path: "z.lnk", reason: "unsupported" },
        { path: "a.lnk", reason: "unsupported" }
      ]
    }

    const prepared = prepareSnapshots(collected)
    expect(Result.map(prepared, ({ layout, skipped }) => ({ layout, skipped }))).toStrictEqual(
      Result.succeed({
        layout: { kind: "folder", files: [{ path: "c.c", snapshot: "snapshot/c.c", encoding: "utf-8" }] },
        skipped: [
          { path: "a.lnk", reason: "unsupported" },
          { path: "b.png", reason: "binary" },
          { path: "z.lnk", reason: "unsupported" }
        ]
      })
    )
  })

  it("テキストが1つも無ければ拒む", () => {
    expect(prepareSnapshots(folder([snapshot("b.png", new Uint8Array([0]))]))).toStrictEqual(Result.fail({ kind: "NoText" }))
  })

  it("UTF-8でないファイルは、指定の文字コードで読めればその文字コードを記録する", () => {
    const files = Result.map(prepareSnapshots(folder([snapshot("a.c", utf8("x")), snapshot("s.c", SJIS)]), "shift_jis"), ({ layout }) =>
      layout.files.map((file) => [file.path, file.encoding])
    )

    expect(files).toStrictEqual(
      Result.succeed([
        ["a.c", "utf-8"],
        ["s.c", "shift_jis"]
      ])
    )
  })

  it("UTF-8でないファイルは、文字コードの指定が無いか、指定で読めなければ拒む", () => {
    expect(prepareSnapshots(folder([snapshot("s.c", SJIS)]))).toStrictEqual(Result.fail({ kind: "UnknownEncoding", paths: ["s.c"] }))
    expect(prepareSnapshots(folder([snapshot("s.c", new Uint8Array([0xff, 0xfe, 0x0a]))]), "shift_jis")).toStrictEqual(
      Result.fail({ kind: "UnknownEncoding", paths: ["s.c"], encoding: "shift_jis" })
    )
  })

  it("差分では、変更前と変更後のファイルを並べ、対応をfilesの添字で持つ", () => {
    const { changes, skipped } = diffChanges(
      FOLDERS,
      new Map([
        ["del.c", utf8("gone")],
        ["mod.c", utf8("old")]
      ]),
      new Map([
        ["add.c", utf8("added")],
        ["mod.c", utf8("new")]
      ])
    )

    const prepared = prepareSnapshots({ kind: "diff", ...FOLDERS, changes, skipped })
    const record = { runId: "r", startTime: "t", targets: ["v1", "v2"], tool: { name: "n", version: "v" }, criteria: [] }
    expect(Result.map(prepared, (value) => buildManifest(value, record))).toStrictEqual(
      Result.succeed({
        ...record,
        kind: "diff",
        files: [
          { path: "add.c", snapshot: "snapshot/after/add.c", encoding: "utf-8", side: "after" },
          { path: "del.c", snapshot: "snapshot/before/del.c", encoding: "utf-8", side: "before" },
          { path: "mod.c", snapshot: "snapshot/before/mod.c", encoding: "utf-8", side: "before" },
          { path: "mod.c", snapshot: "snapshot/after/mod.c", encoding: "utf-8", side: "after" }
        ],
        diff: {
          before: "v1",
          after: "v2",
          pairs: [
            { path: "add.c", status: "added", before: null, after: 0 },
            { path: "del.c", status: "deleted", before: 1, after: null },
            { path: "mod.c", status: "modified", before: 2, after: 3 }
          ]
        }
      })
    )
  })
})
