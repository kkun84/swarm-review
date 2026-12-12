import { differs, pass } from "@tanstack/oracles"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { buildTree, type TreeNode } from "./file-tree.ts"

const SEGMENTS = ["src", "app", "lib", "a.c", "b.c", "日本語", "Z.md"]

const paths = fc.array(fc.array(fc.constantFrom(...SEGMENTS), { minLength: 1, maxLength: 3 }), { maxLength: 8 })

const flatten = <A>(nodes: ReadonlyArray<TreeNode<A>>): ReadonlyArray<readonly [string, A]> =>
  nodes.flatMap((node) => (node.kind === "file" ? [[node.path, node.value] as const] : flatten(node.children)))

const sorted = (names: ReadonlyArray<string>): boolean =>
  names.every((name, at) => at === 0 || (names[at - 1] ?? "").localeCompare(name) <= 0)

const ordered = <A>(nodes: ReadonlyArray<TreeNode<A>>): boolean => {
  const kinds = nodes.map((node) => node.kind)
  const folders = nodes.filter((node) => node.kind === "folder").map((node) => node.name)
  const files = nodes.filter((node) => node.kind === "file").map((node) => node.name)
  return (
    kinds.lastIndexOf("folder") < Math.max(kinds.indexOf("file"), kinds.lastIndexOf("folder") + 1) &&
    sorted(folders) &&
    sorted(files) &&
    nodes.every((node) => node.kind === "file" || ordered(node.children))
  )
}

oracleProperty(
  {
    id: "file-tree/entries",
    law: {
      statement: "階層にしても全てのファイルがちょうど1回ずつ現れ、同じ階層ではフォルダが先、それぞれ名前の順に並ぶ",
      authority: "履歴ツリーの表示の決まり(src/core/file-tree.tsのbuildTreeの説明)",
      limits: "同じパスが2回ある時の並びは確かめない。実行の中でファイルのパスは重ならないため"
    },
    owns: ["src/core/file-tree.ts#buildTree"],
    histories: {
      arbitrary: paths,
      runs: 150,
      fixedSeeds: [31],
      states: ["shared-folder", "file-beside-folder"],
      constructed: [
        {
          name: "同じフォルダの2ファイル",
          enters: ["shared-folder"],
          build: () => [
            ["src", "b.c"],
            ["src", "a.c"]
          ]
        },
        { name: "フォルダと同じ階層のファイル", enters: ["file-beside-folder"], build: () => [["Z.md"], ["src", "a.c"]] }
      ]
    },
    resolve: (segments) => segments.map((parts, at) => ({ path: parts.join("/"), value: at })),
    model: (entries) => entries.map((entry) => [entry.path, entry.value] as const).toSorted(([, left], [, right]) => left - right),
    driver: (entries, observe) => {
      const folders = entries.map((entry) => entry.path.split("/").slice(0, -1).join("/"))
      if (folders.some((folder, at) => folder !== "" && folders.indexOf(folder) !== at)) observe("reach", "shared-folder")
      if (folders.includes("") && folders.some((folder) => folder !== "")) observe("reach", "file-beside-folder")
      observeOutcome(observe, "entries", () => flatten(buildTree(entries)).toSorted(([, left], [, right]) => left - right))
      observeOutcome(observe, "ordered", () => ordered(buildTree(entries)))
    },
    check: (_entries, observations, expected) =>
      differs("entries", "every file once", observations.find((entry) => entry.checkpoint === "entries")?.value, expected) ??
      differs("ordered", "folders first by name", observations.find((entry) => entry.checkpoint === "ordered")?.value, true) ??
      pass
  },
  [
    {
      name: "ファイルを1つ落とした答え",
      law: "every file once",
      history: { constructed: "同じフォルダの2ファイル" },
      corrupt: (trace, entries) =>
        trace.map((entry) =>
          entry.checkpoint === "entries" ? { ...entry, value: entries.slice(1).map((item) => [item.path, item.value]) } : entry
        )
    },
    {
      name: "並びの崩れた答え",
      law: "folders first by name",
      history: { constructed: "フォルダと同じ階層のファイル" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "ordered" ? { ...entry, value: false } : entry))
    }
  ]
)

describe("buildTree", () => {
  it("フォルダを先に、名前の順に並べる", () => {
    const tree = buildTree([
      { path: "z.md", value: 0 },
      { path: "src/b.c", value: 1 },
      { path: "src/a.c", value: 2 },
      { path: "lib/x.c", value: 3 }
    ])
    expect(tree).toStrictEqual([
      { kind: "folder", name: "lib", children: [{ kind: "file", name: "x.c", path: "lib/x.c", value: 3 }] },
      {
        kind: "folder",
        name: "src",
        children: [
          { kind: "file", name: "a.c", path: "src/a.c", value: 2 },
          { kind: "file", name: "b.c", path: "src/b.c", value: 1 }
        ]
      },
      { kind: "file", name: "z.md", path: "z.md", value: 0 }
    ])
  })
})
