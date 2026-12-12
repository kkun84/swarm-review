import { differs, pass, violation } from "@tanstack/oracles"
import type { Log } from "sarif"
import { assert, describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { contentsOf, rawRun, sampleRun, toRun, type RawRun, type RawStatus } from "../layers/test/runs.ts"
import { isObject } from "./json-reader.ts"
import { parseSarif } from "./parse-run.ts"
import { renderSarif, toSarif, type ReviewRun } from "./review-run.ts"

oracleProperty(
  {
    id: "sarif/round-trip",
    law: {
      statement: "実行を結果ファイルに書いて読むと、元の実行と同じになる",
      authority: "docs/review-run-format.md「結果ファイルの例」と「各項目」",
      limits: "この拡張が書いた形のSARIFだけを確かめる"
    },
    owns: ["src/core/review-run.ts#renderSarif", "src/core/parse-run.ts#parseSarif"],
    histories: {
      arbitrary: rawRun,
      runs: 150,
      fixedSeeds: [11, 12],
      states: ["diff", "no-findings", "partial-region"],
      constructed: [
        { name: "差分", enters: ["diff"], build: (raw) => ({ ...raw, kind: "diff" as const }) },
        { name: "指摘なし", enters: ["no-findings"], build: (raw) => ({ ...raw, findings: [] }) },
        {
          name: "行だけの位置",
          enters: ["partial-region"],
          build: (raw) => ({
            ...raw,
            statuses: ["modified", "modified", "modified", "modified"],
            findings: [
              {
                criterion: 0,
                file: 0,
                level: "note" as const,
                message: "変数名が役割を表していない。",
                startLine: 3,
                lines: 0,
                startColumn: undefined,
                width: undefined
              }
            ]
          })
        }
      ]
    },
    resolve: toRun,
    model: (run) => ({ ok: true, run }),
    driver: (run, observe) => {
      if (run.kind === "diff") observe("reach", "diff")

      if (run.findings.length === 0) observe("reach", "no-findings")

      if (run.findings.some((finding) => finding.region.startColumn === undefined)) observe("reach", "partial-region")
      observeOutcome(observe, "parsed", () => parseSarif(renderSarif(run, new Map())))
    },
    check: (_run, observations, expected) => {
      const parsed = observations.find((entry) => entry.checkpoint === "parsed")?.value

      if (parsed === undefined) {
        return violation("parsed", "読み込みの結果がありません", "round trip")
      }

      return differs("parsed", "round trip", parsed, expected) ?? pass
    }
  },
  [
    {
      name: "指摘の観点を取り違えた答え",
      law: "round trip",
      history: { constructed: "行だけの位置" },
      corrupt: (trace, run) =>
        trace.map((entry) =>
          entry.checkpoint === "parsed"
            ? {
                ...entry,
                value: { ok: true, run: { ...run, findings: run.findings.map((finding) => ({ ...finding, criterionId: "other" })) } }
              }
            : entry
        )
    },
    {
      name: "差分の対応を落とした答え",
      law: "round trip",
      history: { constructed: "差分" },
      corrupt: (trace, run) => {
        const withoutDiff = run.kind === "diff" ? { ...run, diff: { ...run.diff, pairs: [] } } : run

        return trace.map((entry) => (entry.checkpoint === "parsed" ? { ...entry, value: { ok: true, run: withoutDiff } } : entry))
      }
    }
  ]
)

const DELETE = Symbol("delete")

type Key = string | number

const setAt = (value: unknown, path: ReadonlyArray<Key>, replacement: unknown): unknown => {
  const [key, ...rest] = path

  if (key === undefined) {
    return replacement
  }

  if (Array.isArray(value) && typeof key === "number") {
    const copy: Array<unknown> = value.slice()
    copy[key] = setAt(copy[key], rest, replacement)

    return copy
  }

  if (isObject(value) && typeof key === "string") {
    const next = setAt(value[key], rest, replacement)
    const { [key]: _removed, ...others } = value

    return next === DELETE ? others : { ...others, [key]: next }
  }

  return value
}

const NO_HELP = new Map<string, string>()

const sarifOf = (run: ReviewRun): unknown => {
  const parsed: unknown = JSON.parse(renderSarif(run, NO_HELP))

  return parsed
}

const edited = (run: ReviewRun, path: ReadonlyArray<Key>, replacement: unknown) =>
  parseSarif(JSON.stringify(setAt(sarifOf(run), path, replacement)))

const parseEdited = (path: ReadonlyArray<Key>, replacement: unknown) => edited(sampleRun, path, replacement)

const finding = (file: number) => ({
  criterion: 0,
  file,
  level: "warning" as const,
  message: "m",
  startLine: 1,
  lines: 0,
  startColumn: undefined,
  width: undefined
})

const RESULT: ReadonlyArray<Key> = ["runs", 0, "results", 0]
const LOCATION: ReadonlyArray<Key> = [...RESULT, "locations", 0, "physicalLocation"]
const RULE: ReadonlyArray<Key> = ["runs", 0, "tool", "driver", "rules", 0]
const ARTIFACT: ReadonlyArray<Key> = ["runs", 0, "artifacts", 0]
const NOTIFICATION: ReadonlyArray<Key> = ["runs", 0, "invocations", 0, "toolExecutionNotifications", 0]
const PREVIOUS: ReadonlyArray<Key> = ["runs", 0, "artifacts", 1, "properties", "reviewRun", "previous"]

const REPOSITORY = "https://github.com/example/app.git"

const diffRun = (statuses: ReadonlyArray<RawStatus>, findings: RawRun["findings"] = []) =>
  toRun({
    kind: "diff",
    successful: true,
    criteria: ["naming"],
    files: ["a.c", "b.c", "c.c"].slice(0, statuses.length),
    statuses,
    findings
  })

describe("toSarif", () => {
  it("SARIF 2.1.0の型に合い、スキーマとリポジトリのURLを書く", () => {
    const log: Log = toSarif(sampleRun, NO_HELP)
    expect([log.version, log.$schema, log.runs[0]?.tool.driver.informationUri, log.runs[0]?.columnKind]).toStrictEqual([
      "2.1.0",
      "https://json.schemastore.org/sarif-2.1.0.json",
      "https://github.com/kkun84/swarm-review",
      "utf16CodeUnits"
    ])
  })

  it("指摘に観点の添字を書き、guidは書かない", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming", "perf"],
      files: ["a.c"],
      findings: [{ ...finding(0), criterion: 1 }]
    })

    const result = toSarif(run, NO_HELP).runs[0]?.results[0]
    expect(result).toMatchObject({ ruleId: "perf", ruleIndex: 1 })
    expect(result).not.toHaveProperty("guid")
  })

  it("パスのレビューでは、対象のフォルダにだけdirectoryの役割を付け、実行のpropertiesは書かない", () => {
    const written = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["README.md", "src/app/main.c", "b.c"],
      findings: [finding(2)]
    })

    assert(written.kind === "paths")
    const run: ReviewRun = { ...written, targets: [...written.targets, { path: "docs/guide.md", directory: false }] }

    const [sarifRun] = toSarif(run, NO_HELP).runs
    expect(sarifRun?.artifacts.map((artifact) => [artifact.location.uri, artifact.roles])).toStrictEqual([
      ["README.md", ["analysisTarget"]],
      ["src/app/main.c", ["analysisTarget"]],
      ["b.c", ["resultFile"]],
      ["src", ["analysisTarget", "directory"]],
      ["docs/guide.md", ["analysisTarget"]]
    ])
    expect(sarifRun).not.toHaveProperty("properties")
  })

  it("パスは区切りごとにパーセントエンコードしてuriにする", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["src/lib/a b.ts", "日本語/ファイル.txt"],
      findings: []
    })

    expect(toSarif(run, NO_HELP).runs[0]?.artifacts.map((artifact) => artifact.location.uri)).toStrictEqual([
      "src/lib/a%20b.ts",
      "%E6%97%A5%E6%9C%AC%E8%AA%9E/%E3%83%95%E3%82%A1%E3%82%A4%E3%83%AB.txt",
      "src"
    ])
  })

  it("観点ファイルをhelpのmarkdownのコードブロックに、終えていない観点をerrorの通知に書く", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })
    const help = new Map([["naming", `# 命名\n\n${"`".repeat(4)}c\nif (a) { b }\n${"`".repeat(4)}\n`]])
    const [sarifRun] = toSarif(run, help).runs
    expect(sarifRun?.tool.driver.rules.map((rule) => rule.help)).toStrictEqual([
      { text: "観点 naming", markdown: "`````markdown\n# 命名\n\n````c\nif (a) {{ b }}\n````\n\n`````" },
      undefined
    ])
    expect(sarifRun?.invocations[0]?.toolExecutionNotifications).toStrictEqual([
      { level: "error", message: { text: "この観点のレビューを終えていません" }, associatedRule: { id: "naming", index: 0 } }
    ])
  })

  it("指摘の文はtextだけに書き、{と}を{{と}}にする", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["a.c"],
      findings: [{ ...finding(0), message: "if (a) { b }" }]
    })

    expect(toSarif(run, NO_HELP).runs[0]?.results[0]?.message).toStrictEqual({ text: "if (a) {{ b }}" })
  })
})

describe("toSarif の差分", () => {
  it("状態をoriginalUriBaseIdsに、変更の種類をrolesに、変更前のファイルをpreviousに書く", () => {
    const [sarifRun] = toSarif(diffRun(["renamed", "modified", "unchanged"]), NO_HELP).runs
    expect(sarifRun?.originalUriBaseIds).toStrictEqual({
      BEFORE: { description: { text: "v1.0" } },
      AFTER: { uri: "./", uriBaseId: "%SRCROOT%", description: { text: "作業ツリー" } }
    })
    expect(sarifRun?.artifacts).toStrictEqual([
      { location: { uri: "old/a.c", uriBaseId: "BEFORE" }, contents: { text: contentsOf("before/old/a.c") } },
      {
        location: { uri: "a.c", uriBaseId: "AFTER" },
        roles: ["analysisTarget", "renamed"],
        contents: { text: contentsOf("after/a.c") },
        properties: { reviewRun: { previous: { uri: "old/a.c", uriBaseId: "BEFORE", index: 0 } } }
      },
      { location: { uri: "b.c", uriBaseId: "BEFORE" }, contents: { text: contentsOf("before/b.c") } },
      {
        location: { uri: "b.c", uriBaseId: "AFTER" },
        roles: ["analysisTarget", "modified"],
        contents: { text: contentsOf("after/b.c") },
        properties: { reviewRun: { previous: { uri: "b.c", uriBaseId: "BEFORE", index: 2 } } }
      },
      { location: { uri: "c.c", uriBaseId: "AFTER" }, roles: ["unmodified"], contents: { text: contentsOf("after/c.c") } }
    ])
    expect(sarifRun?.properties).toStrictEqual({
      reviewRun: { baseRevision: { repositoryUri: REPOSITORY, revisionId: "1111111111111111111111111111111111111111" } }
    })
    expect(sarifRun).not.toHaveProperty("versionControlProvenance")
  })

  it("変更後のリビジョンだけをversionControlProvenanceに書き、mappedToでAFTERに結び付ける", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c"],
      statuses: ["modified"],
      afterRevision: true,
      findings: []
    })

    expect(toSarif(run, NO_HELP).runs[0]?.versionControlProvenance).toStrictEqual([
      {
        repositoryUri: REPOSITORY,
        revisionId: "2222222222222222222222222222222222222222",
        branch: "main",
        mappedTo: { uriBaseId: "AFTER" }
      }
    ])
    expect(toSarif(run, NO_HELP).runs[0]?.originalUriBaseIds).toStrictEqual({
      BEFORE: { description: { text: "v1.0" } },
      AFTER: { description: { text: "main" } }
    })
  })
})

describe("parseSarif", () => {
  it("JSONでなければ理由を返す", () => {
    const parsed = parseSarif("{")
    assert(!parsed.ok)
    expect(parsed.reason.slice(0, "結果ファイル: ".length)).toBe("結果ファイル: ")
    expect(parseSarif("[]")).toStrictEqual({ ok: false, reason: "結果ファイル: オブジェクトではありません" })
  })

  it("パスのレビューの対象を、analysisTargetの役割のうち他の対象の中に無いものから読み、directoryの役割でフォルダと分かる", () => {
    const run = toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["README.md", "src/app/main.c"], findings: [] })
    expect(parseSarif(renderSarif(run, NO_HELP))).toMatchObject({
      ok: true,
      run: {
        targets: [
          { path: "README.md", directory: false },
          { path: "src", directory: true }
        ]
      }
    })
  })

  it("uriはパーセントエンコードを戻して読む", () => {
    const run = toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["a b:c.ts"], findings: [] })
    const parsed = parseSarif(renderSarif(run, NO_HELP))
    assert(parsed.ok)
    expect(parsed.run.artifacts.map((artifact) => artifact.path)).toStrictEqual(["a b:c.ts"])
  })

  it("errorの通知が付いた観点を、終えていないと読む", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })
    const parsed = parseSarif(renderSarif(run, NO_HELP))
    assert(parsed.ok)
    expect(parsed.run.criteria.map((criterion) => criterion.completed)).toStrictEqual([false, true])
  })

  it("指摘の文の{0}を引数に、{{と}}を{と}に戻し、markdownは使わない", () => {
    const message = { text: "{0}の{{a}}は{1}}}", markdown: "**本文**", arguments: ["tmp", "{0}"] }
    const parsed = parseEdited([...RESULT, "message"], message)
    assert(parsed.ok)
    expect(parsed.run.findings[0]?.message).toBe("tmpの{a}は{0}}")
  })

  it("2桁の番号の{10}も引数に戻す", () => {
    const values = Array.from({ length: 11 }, (_, at) => `v${at}`)
    const parsed = parseEdited([...RESULT, "message"], { text: "{10}", arguments: values })
    assert(parsed.ok)
    expect(parsed.run.findings[0]?.message).toBe("v10")
  })

  it("差分で、組の無い変更後のファイルへの指摘と、削除した変更前のファイルを読む", () => {
    const parsed = parseSarif(renderSarif(diffRun(["added", "deleted", "unchanged"], [finding(1)]), NO_HELP))
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect([
      parsed.run.diff.pairs,
      parsed.run.artifacts.map((artifact) => [artifact.side, artifact.path]),
      parsed.run.findings[0]?.artifactIndex
    ]).toStrictEqual([
      [{ status: "added", before: null, after: 0 }],
      [
        ["after", "a.c"],
        ["before", "b.c"],
        ["after", "c.c"]
      ],
      2
    ])
  })

  it("差分で、previousのあるaddedをcopiedとして読み、状態の./をワークスペースそのものとして読む", () => {
    const parsed = parseSarif(renderSarif(diffRun(["copied"]), NO_HELP))
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect([parsed.run.diff.pairs, parsed.run.diff.after.workingTree]).toStrictEqual([[{ status: "copied", before: 0, after: 1 }], ""])
  })

  it("作業ツリーのフォルダのuriから、末尾の/だけを除いて読む", () => {
    const parsed = edited(diffRun(["modified"]), ["runs", 0, "originalUriBaseIds", "AFTER", "uri"], "app/sub%20dir/")
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect(parsed.run.diff.after.workingTree).toBe("app/sub dir")
  })

  it("状態の名前(description)が無ければ、名前の無い状態として読む", () => {
    const parsed = edited(diffRun(["modified"]), ["runs", 0, "originalUriBaseIds", "BEFORE", "description"], DELETE)
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect(parsed.run.diff.before).not.toHaveProperty("label")
  })
})

const REJECTED: ReadonlyArray<readonly [string, ReadonlyArray<Key>, unknown, string]> = [
  [
    "範囲の外のartifact",
    [...LOCATION, "artifactLocation", "index"],
    9,
    "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifactsの範囲の外です"
  ],
  [
    "artifactsの数と同じ添字",
    [...LOCATION, "artifactLocation", "index"],
    3,
    "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifactsの範囲の外です"
  ],
  [
    "中身の無いartifact",
    [...LOCATION, "artifactLocation", "index"],
    2,
    "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifacts[2]にcontents.textがありません"
  ],
  ["rulesに無い観点", [...RESULT, "ruleId"], "other", "runs[0].results[0].ruleId: tool.driver.rulesにありません(other)"],
  [
    "終了行が開始行より前の範囲",
    [...LOCATION, "region"],
    { startLine: 5, endLine: 4 },
    "runs[0].results[0].locations[0].physicalLocation.region: 終了行が開始行より前です"
  ],
  [
    "終了列が開始列より前の範囲",
    [...LOCATION, "region"],
    { startLine: 5, startColumn: 9, endColumn: 3 },
    "runs[0].results[0].locations[0].physicalLocation.region: 終了列が開始列より前です"
  ],
  [
    "0行目",
    [...LOCATION, "region", "startLine"],
    0,
    "runs[0].results[0].locations[0].physicalLocation.region.startLine: 1以上の整数ではありません"
  ],
  [
    "当てる引数の無い{0}",
    [...RESULT, "message"],
    { text: "{0}と{1}", arguments: ["a"] },
    "runs[0].results[0].message.arguments: {1}に当てる要素がありません"
  ],
  ["引数の無い{0}", [...RESULT, "message"], { text: "{0}" }, "runs[0].results[0].message.arguments: {0}に当てる要素がありません"],
  ["markdownだけの指摘の文", [...RESULT, "message"], { markdown: "本文" }, "runs[0].results[0].message.text: 文字列ではありません"],
  [
    "%SRCROOT%でないuriBaseId",
    [...ARTIFACT, "location", "uriBaseId"],
    "AFTER",
    "runs[0].artifacts[0].location.uriBaseId: %SRCROOT%ではありません(AFTER)"
  ],
  [
    "一部の区切りだけ戻せないパーセントエンコード",
    [...ARTIFACT, "location", "uri"],
    "src/a%E3.c",
    "runs[0].artifacts[0].location.uri: パーセントエンコードを戻せません(src/a%E3.c)"
  ]
]

describe("parseSarif の拒む形", () => {
  it.each(REJECTED)("%sを拒む", (_name, path, replacement, reason) => {
    expect(parseEdited(path, replacement)).toStrictEqual({ ok: false, reason })
  })

  it("差分で、uriBaseIdがBEFOREとAFTERのどちらでもないartifactと、変更前のリビジョンの無い実行を拒む", () => {
    const diff = diffRun(["modified"])
    expect([
      edited(diff, [...ARTIFACT, "location", "uriBaseId"], "%SRCROOT%"),
      edited(diff, ["runs", 0, "properties", "reviewRun", "baseRevision"], DELETE)
    ]).toStrictEqual([
      { ok: false, reason: "runs[0].artifacts[0].location.uriBaseId: BEFOREかAFTERではありません(%SRCROOT%)" },
      { ok: false, reason: "runs[0].properties.reviewRun.baseRevision: オブジェクトではありません" }
    ])
  })

  it("差分で、previousの無いmodifiedと、中身の無いartifactを指すpreviousを拒む", () => {
    const diff = diffRun(["modified"])
    expect([edited(diff, PREVIOUS, DELETE), edited(diff, [...PREVIOUS, "index"], 7)]).toStrictEqual([
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous: modifiedなのにありません" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.index: artifactsの範囲の外です" }
    ])
  })
})

const jsonPath = (path: ReadonlyArray<Key>): string =>
  path.map((key, at) => (typeof key === "number" ? `[${key}]` : at === 0 ? key : `.${key}`)).join("")

const BEFORE: ReadonlyArray<Key> = ["runs", 0, "originalUriBaseIds", "BEFORE"]
const AFTER: ReadonlyArray<Key> = ["runs", 0, "originalUriBaseIds", "AFTER"]
const PROVENANCE: ReadonlyArray<Key> = ["runs", 0, "versionControlProvenance"]

const brokenDiff: ReadonlyArray<readonly [string, ReadonlyArray<Key>, unknown]> = [
  ["runs[0].originalUriBaseIds", ["runs", 0, "originalUriBaseIds"], "x"],
  ["runs[0].originalUriBaseIds.BEFORE", BEFORE, "x"],
  ["runs[0].originalUriBaseIds.BEFORE.description", [...BEFORE, "description"], "x"],
  ["runs[0].originalUriBaseIds.BEFORE.description.text", [...BEFORE, "description", "text"], 1],
  ["runs[0].originalUriBaseIds.AFTER", AFTER, "x"],
  ["runs[0].originalUriBaseIds.AFTER.uri", [...AFTER, "uri"], ""],
  ["runs[0].originalUriBaseIds.AFTER.uri", [...AFTER, "uri"], "a%E3/"],
  ["runs[0].versionControlProvenance", AFTER, {}],
  ["runs[0].properties", ["runs", 0, "properties"], "x"],
  ["runs[0].properties.reviewRun", ["runs", 0, "properties", "reviewRun"], "x"],
  ["runs[0].artifacts[1].properties.reviewRun.previous", PREVIOUS, "x"],
  ["runs[0].artifacts[1].properties.reviewRun.previous.index", [...PREVIOUS, "index"], "x"]
]

const versioned = toRun({
  kind: "diff",
  successful: true,
  criteria: ["naming"],
  files: ["a.c"],
  statuses: ["modified"],
  afterRevision: true,
  findings: []
})

const brokenProvenance: ReadonlyArray<readonly [string, unknown]> = [
  ["runs[0].versionControlProvenance", "x"],
  ["runs[0].versionControlProvenance[0]", []],
  ["runs[0].versionControlProvenance[0]", ["x"]]
]

describe("parseSarif の誤りの場所", () => {
  const broken: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]> = [
    [["runs"], DELETE],
    [["runs", 0, "tool", "driver"], "x"],
    [["runs", 0, "tool", "driver", "name"], DELETE],
    [["runs", 0, "tool", "driver", "version"], DELETE],
    [[...RULE, "id"], DELETE],
    [[...RULE, "name"], DELETE],
    [["runs", 0, "invocations"], "x"],
    [["runs", 0, "invocations", 0], "x"],
    [["runs", 0, "invocations", 0, "startTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "endTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "executionSuccessful"], "yes"],
    [["runs", 0, "invocations", 0, "toolExecutionNotifications"], DELETE],
    [[...ARTIFACT, "location"], "x"],
    [[...ARTIFACT, "location", "uriBaseId"], 1],
    [[...ARTIFACT, "location", "uri"], DELETE],
    [[...ARTIFACT, "roles"], "analysisTarget"],
    [[...ARTIFACT, "contents"], "x"],
    [[...ARTIFACT, "contents", "text"], 1],
    [[...RESULT, "ruleId"], DELETE],
    [[...RESULT, "locations"], "x"],
    [[...RESULT, "level"], DELETE],
    [[...RESULT, "message", "arguments"], "a"],
    [LOCATION, "x"],
    [[...LOCATION, "artifactLocation"], DELETE],
    [[...LOCATION, "region", "startColumn"], "9"],
    [[...LOCATION, "region", "endLine"], "9"],
    [[...LOCATION, "region", "endColumn"], "9"]
  ]

  it.each(broken.map(([path, replacement]) => [jsonPath(path), path, replacement] as const))(
    "%sが壊れていれば、その場所を理由の先頭に書く",
    (name, path, replacement) => {
      const parsed = parseEdited(path, replacement)
      assert(!parsed.ok)
      expect(parsed.reason.slice(0, name.length + 2)).toBe(`${name}: `)
    }
  )

  it("通知の観点が壊れていれば、その場所を理由の先頭に書く", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming"], files: ["a.c"], findings: [] })
    expect([
      edited(run, [...NOTIFICATION, "associatedRule"], "x"),
      edited(run, [...NOTIFICATION, "associatedRule", "id"], "")
    ]).toStrictEqual([
      { ok: false, reason: "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule: オブジェクトではありません" },
      { ok: false, reason: "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule.id: 空の文字列です" }
    ])
  })

  it.each(brokenDiff)("差分で%sが壊れていれば、その場所を理由の先頭に書く", (name, path, replacement) => {
    const parsed = edited(diffRun(["modified"]), path, replacement)
    assert(!parsed.ok)
    expect(parsed.reason.slice(0, name.length + 2)).toBe(`${name}: `)
  })

  it.each(brokenProvenance)("変更後がリビジョンの差分で%sが壊れていれば、その場所を理由の先頭に書く", (name, replacement) => {
    const parsed = edited(versioned, PROVENANCE, replacement)
    assert(!parsed.ok)
    expect(parsed.reason.slice(0, name.length + 2)).toBe(`${name}: `)
  })
})
