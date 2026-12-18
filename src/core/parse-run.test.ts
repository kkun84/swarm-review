import { differs, pass, violation } from "@tanstack/oracles"
import type { Log } from "sarif"
import { assert, describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { checkedRun, contentsOf, findingGuid, rawRun, sampleRun, toRun, type RawRun, type RawStatus } from "../layers/test/runs.ts"
import { isObject } from "./json-reader.ts"
import { parseSarif } from "./parse-run.ts"
import { criteriaOf, criterionOf, renderSarif, ruleLabel, toSarif, type ReviewRun } from "./review-run.ts"

oracleProperty(
  {
    id: "sarif/round-trip",
    law: {
      statement: "実行を結果ファイルに書いて読むと、元の実行と同じになる",
      authority: "docs/review-run-format.md「結果ファイルの例」と「各項目」",
      limits: "この拡張機能が書いた形のSARIFだけを確かめる"
    },
    owns: ["src/core/review-run.ts#renderSarif", "src/core/parse-run.ts#parseSarif"],
    histories: {
      arbitrary: rawRun,
      runs: 150,
      fixedSeeds: [11, 12],
      states: ["diff", "no-findings", "partial-region", "fix", "deleting-fix"],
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
        },
        {
          name: "行を消す修正案",
          enters: ["fix", "deleting-fix"],
          build: (raw) => ({
            ...raw,
            kind: "paths" as const,
            findings: [
              {
                criterion: 0,
                file: 0,
                level: "warning" as const,
                message: "変数名が役割を表していない。",
                startLine: 2,
                lines: 1,
                startColumn: undefined,
                width: undefined,
                fix: { description: "変数名が役割を表していない。", lines: 0 }
              }
            ]
          })
        }
      ]
    },
    resolve: toRun,
    model: (run) => ({ ok: true, run: run }),
    driver: (run, observe) => {
      if (run.kind === "diff") observe("reach", "diff")

      if (run.findings.length === 0) observe("reach", "no-findings")

      if (run.findings.some((finding) => finding.region.startColumn === undefined)) observe("reach", "partial-region")

      if (run.findings.some((finding) => finding.fix !== undefined)) observe("reach", "fix")

      if (run.findings.some((finding) => finding.fix?.lines.length === 0)) observe("reach", "deleting-fix")
      observeOutcome(observe, "parsed", () => parseSarif(renderSarif(run)))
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
                value: {
                  ok: true,
                  run: { ...run, findings: run.findings.map((finding) => ({ ...finding, ruleId: "other" })) }
                }
              }
            : entry
        )
    },
    {
      name: "修正案の行を落とした答え",
      law: "round trip",
      history: { constructed: "行を消す修正案" },
      corrupt: (trace, run) =>
        trace.map((entry) =>
          entry.checkpoint === "parsed"
            ? {
                ...entry,
                value: {
                  ok: true,
                  run: {
                    ...run,
                    findings: run.findings.map((finding) => ({
                      ...finding,
                      fix: { description: "変数名が役割を表していない。", lines: [""] }
                    }))
                  }
                }
              }
            : entry
        )
    },
    {
      name: "差分の対応を落とした答え",
      law: "round trip",
      history: { constructed: "差分" },
      corrupt: (trace, run) => {
        const plain = run
        const withoutDiff = plain.kind === "diff" ? { ...plain, diff: { ...plain.diff, pairs: [] } } : plain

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

const sarifOf = (run: ReviewRun): unknown => {
  const parsed: unknown = JSON.parse(renderSarif(run))

  return parsed
}

const edited = (run: ReviewRun, path: ReadonlyArray<Key>, replacement: unknown) =>
  parseSarif(JSON.stringify(setAt(sarifOf(run), path, replacement)))

const parseEdited = (path: ReadonlyArray<Key>, replacement: unknown) => edited(sampleRun, path, replacement)

const editedAll = (run: ReviewRun, edits: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]>) =>
  parseSarif(JSON.stringify(edits.reduce((sarif, [path, replacement]) => setAt(sarif, path, replacement), sarifOf(run))))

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
const TARGET: ReadonlyArray<Key> = ["runs", 0, "artifacts", 2]
const NOTIFICATION: ReadonlyArray<Key> = ["runs", 0, "invocations", 0, "toolExecutionNotifications", 0]
const PREVIOUS: ReadonlyArray<Key> = ["runs", 0, "artifacts", 1, "properties", "reviewRun", "previous"]

const REPOSITORY = "https://github.com/example/app.git"

const RAW_DIFF: RawRun = { kind: "diff", successful: true, criteria: ["naming"], files: ["a.c"], statuses: ["modified"], findings: [] }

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
  it("SARIF 2.1.0の型に合い、スキーマ、形式の版、実行のguidを書く", () => {
    const log: Log = toSarif(sampleRun)
    expect([
      log.version,
      log.$schema,
      log.properties?.["reviewRun"],
      log.runs[0]?.automationDetails?.guid,
      log.runs[0]?.columnKind
    ]).toStrictEqual(["2.1.0", "https://json.schemastore.org/sarif-2.1.0.json", { formatVersion: 2 }, sampleRun.guid, "utf16CodeUnits"])
  })

  it("ツールのinformationUriは、実行に有るときだけ書く", () => {
    expect([
      toSarif(sampleRun).runs[0]?.tool.driver.informationUri,
      toSarif(checkedRun({ ...sampleRun, tool: { ...sampleRun.tool, informationUri: "https://example.com/tool" } })).runs[0]?.tool.driver
        .informationUri
    ]).toStrictEqual([undefined, "https://example.com/tool"])
  })

  it("観点の文書のある観点を、観点のIDで引く", () => {
    const run = toRun({ kind: "paths", successful: true, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })

    expect([criteriaOf(run).map((criterion) => criterion.rule.id), criterionOf(run, "perf")?.rule.id]).toStrictEqual([
      ["naming", "perf"],
      "perf"
    ])
  })

  it("観点フォルダも説明も無い実行は、ツールと観点のidだけを書き、originalUriBaseIdsを書かない", () => {
    const { criteria: _criteria, ...withoutCriteria } = sampleRun
    const run = toSarif(checkedRun({ ...withoutCriteria, tool: { name: "reviewdesk" }, rules: [{ id: "naming" }] })).runs[0]

    assert(run !== undefined)
    expect([run.tool.driver, "originalUriBaseIds" in run]).toStrictEqual([{ name: "reviewdesk", rules: [{ id: "naming" }] }, false])
  })

  it("ツールの名前とバージョンをfullNameに書く", () => {
    expect(toSarif(sampleRun).runs[0]?.tool.driver.fullName).toBe("reviewdesk 0.1.0")
  })

  it("指摘に観点の添字と、返信の宛先にするguidを書く", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming", "perf"],
      files: ["a.c"],
      findings: [{ ...finding(0), criterion: 1 }]
    })

    const result = toSarif(run).runs[0]?.results[0]
    expect(result).toMatchObject({ guid: findingGuid(0), ruleId: "perf", ruleIndex: 1, suppressions: [] })
    expect(result).not.toHaveProperty("properties")
  })
})

describe("toSarifのファイルと文", () => {
  it("パスのレビューでは、レビューしたファイルと対象にanalysisTargetを、対象のフォルダにだけdirectoryを付け、実行のpropertiesは書かない", () => {
    const written = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["README.md", "src/app/main.c", "b.c"],
      listed: [{ path: "src/clean.c", status: "modified" }],
      findings: [finding(2)]
    })

    assert(written.kind === "paths")

    const run: ReviewRun = {
      ...written,
      targets: [...written.targets, { path: "docs/guide.md", directory: false }],
      files: [...written.files, "docs/guide.md"]
    }

    const [sarifRun] = toSarif(run).runs
    expect(sarifRun?.artifacts.map((artifact) => [artifact.location.uri, artifact.roles, "contents" in artifact])).toStrictEqual([
      ["README.md", ["analysisTarget"], true],
      ["src/app/main.c", ["analysisTarget"], true],
      ["b.c", ["resultFile"], true],
      ["docs/guide.md", ["analysisTarget"], false],
      ["src", ["analysisTarget", "directory"], false],
      ["src/clean.c", ["analysisTarget"], false]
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

    expect(toSarif(run).runs[0]?.artifacts.map((artifact) => artifact.location.uri)).toStrictEqual([
      "src/lib/a%20b.ts",
      "%E6%97%A5%E6%9C%AC%E8%AA%9E/%E3%83%95%E3%82%A1%E3%82%A4%E3%83%AB.txt",
      "src"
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

    expect(toSarif(run).runs[0]?.results[0]?.message).toStrictEqual({ text: "if (a) {{ b }}" })
  })
})

describe("toSarifの観点", () => {
  it("観点のIDと、題を短い説明に、説明を詳しい説明とhelpのtextに、本文をhelpのmarkdownのコードブロックに書く", () => {
    const run = toRun({ kind: "paths", successful: true, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })

    expect(toSarif(run).runs[0]?.tool.driver.rules).toStrictEqual([
      {
        id: "naming",
        shortDescription: { text: "観点 naming" },
        fullDescription: { text: "namingの観点で問題を探す。{{0}}のような波括弧も文字のまま書く。" },
        helpUri: "https://example.com/rules/naming",
        help: {
          text: "namingの観点で問題を探す。{{0}}のような波括弧も文字のまま書く。",
          markdown: "`````markdown\n# 観点 naming\n\n````c\nif (a) {{ b }}\n````\n\n`````"
        }
      },
      {
        id: "perf",
        shortDescription: { text: "観点 perf" },
        fullDescription: { text: "perfの観点で問題を探す。{{0}}のような波括弧も文字のまま書く。" },
        help: {
          text: "perfの観点で問題を探す。{{0}}のような波括弧も文字のまま書く。",
          markdown: "```markdown\n# 観点 perf\n\n本文\n\n```"
        }
      }
    ])
  })

  it("終えていない観点をerrorの通知に書く", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })
    expect(toSarif(run).runs[0]?.invocations[0]?.toolExecutionNotifications).toStrictEqual([
      { level: "error", message: { text: "この観点のレビューを終えていません" }, associatedRule: { id: "naming", index: 0 } }
    ])
  })
})

describe("toSarifの差分", () => {
  it("状態をoriginalUriBaseIdsに、変更の種類をrolesに、変更前のファイルをpreviousに書く", () => {
    const [sarifRun] = toSarif(diffRun(["renamed", "modified", "unchanged"])).runs
    expect(sarifRun?.originalUriBaseIds).toStrictEqual({
      CRITERIA: { uri: "review-criteria/", uriBaseId: "%SRCROOT%" },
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

    expect(toSarif(run).runs[0]?.versionControlProvenance).toStrictEqual([
      {
        repositoryUri: REPOSITORY,
        revisionId: "2222222222222222222222222222222222222222",
        branch: "main",
        mappedTo: { uriBaseId: "AFTER" }
      }
    ])
    expect(toSarif(run).runs[0]?.originalUriBaseIds).toStrictEqual({
      CRITERIA: { uri: "review-criteria/", uriBaseId: "%SRCROOT%" },
      BEFORE: { description: { text: "v1.0" } },
      AFTER: { description: { text: "main" } }
    })
  })
})

describe("parseSarifの観点", () => {
  it("errorの通知が付いた観点を、終えていないと読む", () => {
    const run = toRun({ kind: "paths", successful: false, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })
    const parsed = parseSarif(renderSarif(run))
    assert(parsed.ok)
    expect(parsed.run.criteria?.unfinished).toStrictEqual(["naming"])
  })

  it("観点の説明とhelpUriと、helpのmarkdownのコードブロックの中の本文を、波括弧を戻して読む", () => {
    const parsed = parseSarif(renderSarif(sampleRun))
    assert(parsed.ok)
    expect([parsed.run.rules[0], parsed.run.criteria?.documents[0]]).toStrictEqual([
      {
        id: "naming",
        shortDescription: "観点 naming",
        fullDescription: "namingの観点で問題を探す。{0}のような波括弧も文字のまま書く。",
        helpUri: "https://example.com/rules/naming"
      },
      { ruleId: "naming", body: "# 観点 naming\n\n````c\nif (a) { b }\n````\n" }
    ])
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
    expect(parseSarif(renderSarif(run))).toMatchObject({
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
    const parsed = parseSarif(renderSarif(run))
    assert(parsed.ok)
    expect(parsed.run.artifacts.map((artifact) => artifact.path)).toStrictEqual(["a b:c.ts"])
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
    const parsed = parseSarif(renderSarif(diffRun(["added", "deleted", "unchanged"], [finding(1)])))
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
    const parsed = parseSarif(renderSarif(diffRun(["copied"])))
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

describe("レビューしたファイル", () => {
  it("スナップショットの無い変更も、中身を持たないanalysisTargetの要素に書き、削除したファイルは変更前の側に書く", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["a.c"],
      statuses: ["modified"],
      listed: [
        { path: "add.c", status: "added" },
        { path: "copy.c", status: "copied" },
        { path: "gone.c", status: "deleted" },
        { path: "mod.c", status: "modified" },
        { path: "move.c", status: "renamed" }
      ],
      findings: []
    })

    expect(toSarif(run).runs[0]?.artifacts.slice(2)).toStrictEqual([
      { location: { uri: "add.c", uriBaseId: "AFTER" }, roles: ["analysisTarget", "added"] },
      {
        location: { uri: "copy.c", uriBaseId: "AFTER" },
        roles: ["analysisTarget", "added"],
        properties: { reviewRun: { previous: { uri: "old/copy.c", uriBaseId: "BEFORE" } } }
      },
      { location: { uri: "gone.c", uriBaseId: "BEFORE" }, roles: ["analysisTarget", "deleted"] },
      {
        location: { uri: "mod.c", uriBaseId: "AFTER" },
        roles: ["analysisTarget", "modified"],
        properties: { reviewRun: { previous: { uri: "mod.c", uriBaseId: "BEFORE" } } }
      },
      {
        location: { uri: "move.c", uriBaseId: "AFTER" },
        roles: ["analysisTarget", "renamed"],
        properties: { reviewRun: { previous: { uri: "old/move.c", uriBaseId: "BEFORE" } } }
      }
    ])
  })

  it("パスのレビューでレビューしたファイルを、directoryの無いanalysisTargetの要素から、中身の有無によらず読む", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["README.md", "src/app/main.c", "b.c"],
      listed: [{ path: "src/clean.c", status: "modified" }],
      findings: []
    })

    expect(parseSarif(renderSarif(run))).toMatchObject({ ok: true, run: { files: ["README.md", "src/app/main.c", "src/clean.c"] } })
  })

  it("差分の変更の一覧を、スナップショットのある変更と無い変更の両方から、パスの順に読む", () => {
    const run = toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["b.c", "d.c"],
      statuses: ["renamed", "unchanged"],
      listed: [
        { path: "c.c", status: "deleted" },
        { path: "a.c", status: "copied" }
      ],
      findings: []
    })

    const parsed = parseSarif(renderSarif(run))
    assert(parsed.ok)
    assert(parsed.run.kind === "diff")
    expect(parsed.run.diff.changes).toStrictEqual([
      { status: "copied", before: "old/a.c", after: "a.c" },
      { status: "renamed", before: "old/b.c", after: "b.c" },
      { status: "deleted", before: "c.c", after: null }
    ])
  })
})

describe("parseSarifの対象", () => {
  it("中身の無い対象のuriの./を、ワークスペースそのものとして読む", () => {
    const parsed = parseEdited([...TARGET, "location", "uri"], "./")
    assert(parsed.ok)
    assert(parsed.run.kind === "paths")
    expect(parsed.run.targets).toStrictEqual([{ path: "", directory: true }])
  })
})

const REPLIED = toRun({
  kind: "paths",
  successful: true,
  criteria: ["naming"],
  files: ["src/app/main.c"],
  findings: [{ ...finding(0), replies: [{ agent: false, text: "仕様どおりなので直さない。{0}も文字のまま", state: "not_planned" }] }]
})

const REPLY = {
  id: "6f9619ff-8b86-4d01-b42d-00c04fc964ff",
  timeUtc: "2026-12-12T01:00:00.000Z",
  author: { name: "suzuki", kind: "person" },
  message: { text: "確かめた。" }
}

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
    "スナップショットの無いartifactを指す指摘",
    [...LOCATION, "artifactLocation"],
    { uri: "src", uriBaseId: "%SRCROOT%", index: 2 },
    "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: artifacts[2]にcontents.textがありません"
  ],
  [
    "indexの指すartifactと違うuri",
    [...LOCATION, "artifactLocation", "uri"],
    "src/app/clean.c",
    "runs[0].results[0].locations[0].physicalLocation.artifactLocation: uriとuriBaseIdが、indexの指すartifacts[0]と違います(%SRCROOT% src/app/clean.c)"
  ],
  [
    "indexの無い指摘の場所",
    [...LOCATION, "artifactLocation", "index"],
    DELETE,
    "runs[0].results[0].locations[0].physicalLocation.artifactLocation.index: 0以上の整数ではありません"
  ],
  [
    "ruleIdと違う観点を指すruleIndex",
    [...RESULT, "ruleId"],
    "other",
    "runs[0].results[0].ruleIndex: tool.driver.rulesのotherを指していません"
  ],
  ["rulesの範囲の外のruleIndex", [...RESULT, "ruleIndex"], 1, "runs[0].results[0].ruleIndex: tool.driver.rulesのnamingを指していません"],
  [
    "スナップショットの行数を超える位置",
    [...LOCATION, "region", "startLine"],
    300,
    "runs[0].results[0].locations[0].physicalLocation.region: スナップショットの範囲の外です。行と列は、スナップショットの行数と各行のUTF-16のコード単位の数の中に収めてください"
  ],
  [
    "スナップショットの行の長さを超える列",
    [...LOCATION, "region"],
    { startLine: 42, startColumn: 101, endColumn: 102 },
    "runs[0].results[0].locations[0].physicalLocation.region: スナップショットの範囲の外です。行と列は、スナップショットの行数と各行のUTF-16のコード単位の数の中に収めてください"
  ],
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
    "大文字のguid",
    [...RESULT, "guid"],
    "0F8FAD5B-D9CB-469F-A165-70867728950E",
    "runs[0].results[0].guid: 小文字の16進数のUUID(8-4-4-4-12の形)ではありません"
  ],
  [
    "返信の無い指摘の抑制",
    [...RESULT, "suppressions"],
    [{ kind: "external", status: "accepted", justification: "理由" }],
    "runs[0].results[0].suppressions: 予定なしとしてクローズしていない指摘に抑制があります"
  ],
  [
    "予定なしとしてクローズした指摘の抑制の欠け",
    [...RESULT, "properties"],
    { reviewRun: { replies: [{ ...REPLY, state: "not_planned" }] } },
    "runs[0].results[0].suppressions: 最後に予定なしとしてクローズした返信の理由と一致する抑制要素が1件ではありません"
  ],
  [
    "状態を変えない空の返信",
    [...RESULT, "properties"],
    { reviewRun: { replies: [{ ...REPLY, message: { text: "" } }] } },
    "runs[0].results[0].properties.reviewRun.replies[0].message.text: 状態を変えない返信の文が空です"
  ],
  [
    "理由の無い予定なしとしてのクローズ",
    [...RESULT, "properties"],
    { reviewRun: { replies: [{ ...REPLY, message: { text: "" }, state: "not_planned" }] } },
    "runs[0].results[0].properties.reviewRun.replies[0].message.text: 予定なしとしてクローズする理由が空です"
  ],
  [
    "知らない状態",
    [...RESULT, "properties"],
    { reviewRun: { replies: [{ ...REPLY, state: "underReview" }] } },
    "runs[0].results[0].properties.reviewRun.replies[0].state: open、completed、not_plannedのどれでもありません"
  ],
  [
    "前に余計な文字のあるguid",
    [...RESULT, "guid"],
    "x0f8fad5b-d9cb-469f-a165-70867728950e",
    "runs[0].results[0].guid: 小文字の16進数のUUID(8-4-4-4-12の形)ではありません"
  ],
  [
    "後ろに余計な文字のあるguid",
    [...RESULT, "guid"],
    "0f8fad5b-d9cb-469f-a165-70867728950ex",
    "runs[0].results[0].guid: 小文字の16進数のUUID(8-4-4-4-12の形)ではありません"
  ],
  [
    "文の無い返信",
    [...RESULT, "properties"],
    { reviewRun: { replies: [{ ...REPLY, message: {} }] } },
    "runs[0].results[0].properties.reviewRun.replies[0].message.text: 文字列ではありません"
  ],
  [
    "一部の区切りだけ戻せないパーセントエンコード",
    [...ARTIFACT, "location", "uri"],
    "src/a%E3.c",
    "runs[0].artifacts[0].location.uri: パーセントエンコードを戻せません(src/a%E3.c)"
  ],
  [
    "ワークスペースの外を指すスナップショットのパス",
    [...ARTIFACT, "location", "uri"],
    "../a.c",
    "runs[0].artifacts[0].location.uri: %SRCROOT%の中を指す相対パスではありません(../a.c)"
  ],
  [
    "パーセントエンコードを戻すと外を指すスナップショットのパス",
    [...ARTIFACT, "location", "uri"],
    "src/..%2F..%2Fa.c",
    "runs[0].artifacts[0].location.uri: %SRCROOT%の中を指す相対パスではありません(src/../../a.c)"
  ],
  [
    "絶対パスのスナップショット",
    [...ARTIFACT, "location", "uri"],
    "/etc/passwd",
    "runs[0].artifacts[0].location.uri: %SRCROOT%の中を指す相対パスではありません(/etc/passwd)"
  ],
  [
    "フォルダそのものを指すスナップショット",
    [...ARTIFACT, "location", "uri"],
    "./",
    "runs[0].artifacts[0].location.uri: %SRCROOT%の中を指す相対パスではありません()"
  ],
  [
    "観点ファイルの本文をコードブロックに入れていないhelp",
    [...RULE, "help", "markdown"],
    "# 観点 naming",
    "runs[0].tool.driver.rules[0].help.markdown: 観点ファイルの本文を、言語名markdownのコードブロックに入れていません"
  ],
  [
    "ワークスペースの外を指す対象",
    [...TARGET, "location", "uri"],
    "../src",
    "runs[0].artifacts[2].location.uri: %SRCROOT%の中を指す相対パスではありません(../src)"
  ]
]

describe("parseSarifの観点ID", () => {
  it("rulesに無い観点の指摘を拒む", () => {
    expect(
      editedAll(sampleRun, [
        [[...RESULT, "ruleId"], "other"],
        [[...RESULT, "ruleIndex"], DELETE]
      ])
    ).toStrictEqual({ ok: false, reason: "runs[0].results[0].ruleId: tool.driver.rulesにありません(other)" })
  })

  it.each(["../../outside", "/outside", "dir\\naming"])("観点フォルダのある実行で、観点フォルダの外を指す観点ID(%s)を拒む", (id) => {
    expect(
      editedAll(sampleRun, [
        [[...RULE, "id"], id],
        [[...RESULT, "ruleId"], id]
      ])
    ).toStrictEqual({ ok: false, reason: `runs[0].tool.driver.rules[0].id: 観点フォルダの中を指す相対パスではありません(${id})` })
  })
})

describe("parseSarifの拒む形", () => {
  it.each(REJECTED)("%sを拒む", (_name, path, replacement, reason) => {
    expect(parseEdited(path, replacement)).toStrictEqual({ ok: false, reason })
  })

  it("予定なしとしてクローズした理由と違う抑制と、2つ目の抑制を拒む", () => {
    const suppression = { kind: "external", status: "accepted", justification: "仕様どおりなので直さない。{0}も文字のまま" }
    const reason = "runs[0].results[0].suppressions: 最後に予定なしとしてクローズした返信の理由と一致する抑制要素が1件ではありません"

    expect([
      edited(REPLIED, [...RESULT, "suppressions", 0, "justification"], "別の理由"),
      edited(REPLIED, [...RESULT, "suppressions"], [suppression, suppression])
    ]).toStrictEqual([
      { ok: false, reason },
      { ok: false, reason }
    ])
  })

  it("前の指摘と同じguidの指摘を拒む", () => {
    const twice = toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["a.c"], findings: [finding(0), finding(0)] })

    expect(edited(twice, ["runs", 0, "results", 1, "guid"], findingGuid(0))).toStrictEqual({
      ok: false,
      reason: "runs[0].results[1].guid: 前の指摘と同じです"
    })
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

  it("差分で、ワークスペースの外を指す作業ツリーと、状態のフォルダの外を指すスナップショットを拒む", () => {
    const diff = diffRun(["modified"])
    expect([
      edited(diff, ["runs", 0, "originalUriBaseIds", "AFTER", "uri"], "../other/"),
      edited(diff, [...ARTIFACT, "location", "uri"], "..%5Ca.c")
    ]).toStrictEqual([
      { ok: false, reason: "runs[0].originalUriBaseIds.AFTER.uri: ワークスペースの中のフォルダを指す相対パスではありません(../other)" },
      { ok: false, reason: "runs[0].artifacts[0].location.uri: BEFOREの中を指す相対パスではありません(..\\a.c)" }
    ])
  })

  it("差分で、previousの無いmodifiedと、中身の無いartifactを指すpreviousを拒む", () => {
    const diff = diffRun(["modified"])
    expect([edited(diff, PREVIOUS, DELETE), edited(diff, [...PREVIOUS, "index"], 7)]).toStrictEqual([
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous: modifiedですが、変更前のファイルの情報がありません" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.index: artifactsの範囲の外です" }
    ])
  })

  it("差分で、スナップショットの組でindexの無いprevious、BEFORE以外を指すprevious、変更の種類の無いレビューしたファイルを拒む", () => {
    const diff = diffRun(["modified"])
    const deleted = toRun({ ...RAW_DIFF, listed: [{ path: "gone.c", status: "deleted" }] })

    expect([
      edited(diff, [...PREVIOUS, "index"], DELETE),
      edited(diff, [...PREVIOUS, "uriBaseId"], "AFTER"),
      edited(diff, [...PREVIOUS, "uri"], "../a.c"),
      edited(diff, [...PREVIOUS, "uriBaseId"], 1),
      edited(diff, [...PREVIOUS, "uri"], ""),
      edited(diff, [...PREVIOUS, "uri"], "%E0"),
      edited(diff, ["runs", 0, "artifacts", 1, "roles"], ["analysisTarget"]),
      edited(deleted, ["runs", 0, "artifacts", 2, "roles"], ["analysisTarget"])
    ]).toStrictEqual([
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.index: 0以上の整数ではありません" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.uriBaseId: BEFOREではありません(AFTER)" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.uri: BEFOREの中を指す相対パスではありません(../a.c)" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.uriBaseId: 文字列ではありません" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.uri: 空の文字列です" },
      { ok: false, reason: "runs[0].artifacts[1].properties.reviewRun.previous.uri: パーセントエンコードを戻せません(%E0)" },
      { ok: false, reason: "runs[0].artifacts[1].roles: 変更の種類がありません" },
      { ok: false, reason: "runs[0].artifacts[2].roles: 変更前のファイルですが、deletedがありません" }
    ])
  })
})

const FIXED = toRun({
  kind: "paths",
  successful: true,
  criteria: ["naming"],
  files: ["a.c", "b.c"],
  findings: [{ ...finding(0), startLine: 2, fix: { description: "変数名が役割を表していない。", lines: 2 } }]
})

const FIX: ReadonlyArray<Key> = [...RESULT, "fixes", 0]
const CHANGE: ReadonlyArray<Key> = [...FIX, "artifactChanges", 0]
const REPLACEMENT: ReadonlyArray<Key> = [...CHANGE, "replacements", 0]

describe("parseSarifの修正案", () => {
  it("修正案をSARIFの標準の項目に書く", () => {
    expect(JSON.stringify(sarifOf(FIXED))).toContain(
      JSON.stringify({
        description: { text: "変数名が役割を表していない。" },
        artifactChanges: [
          {
            artifactLocation: { uri: "a.c", uriBaseId: "%SRCROOT%", index: 0 },
            replacements: [{ deletedRegion: { startLine: 2 }, insertedContent: { text: "  return count {0};" } }]
          }
        ]
      })
    )
  })

  it("修正案の無い指摘はfixesを書かず、空のfixesは修正案の無い指摘として読む", () => {
    expect(JSON.stringify(sarifOf(sampleRun))).not.toContain('"fixes"')
    const parsed = edited(FIXED, [...RESULT, "fixes"], [])
    assert(parsed.ok)
    expect(parsed.run.findings[0]?.fix).toBeUndefined()
  })
})

describe("parseSarifの修正案の変更の場所", () => {
  it("変更の場所に添字が無くても、uriとuriBaseIdで指摘のファイルを指していれば修正案として読む", () => {
    const parsed = edited(FIXED, [...CHANGE, "artifactLocation", "index"], DELETE)
    assert(parsed.ok)
    expect(parsed.run.findings[0]?.fix).toStrictEqual({ description: "変数名が役割を表していない。", lines: ["  return count {0};"] })
  })

  it("変更の場所に添字が無く、uriとuriBaseIdの指すファイルがartifactsに無い修正案を拒む", () => {
    expect(
      editedAll(FIXED, [
        [[...CHANGE, "artifactLocation", "index"], DELETE],
        [[...CHANGE, "artifactLocation", "uri"], "other.c"]
      ])
    ).toStrictEqual({
      ok: false,
      reason: `${jsonPath([...CHANGE, "artifactLocation"])}: uriとuriBaseIdの指すファイルがartifactsにありません(%SRCROOT% other.c)`
    })
  })

  it.each([
    ["2つ以上の修正案", [...RESULT, "fixes", 1], { description: { text: "x" }, artifactChanges: [] }],
    ["別のファイルへの変更", [...CHANGE, "artifactLocation"], { uri: "b.c", uriBaseId: "%SRCROOT%", index: 1 }],
    [
      "2つ目のファイルの変更",
      [...FIX, "artifactChanges", 1],
      {
        artifactLocation: { uri: "a.c", uriBaseId: "%SRCROOT%", index: 0 },
        replacements: [{ deletedRegion: { startLine: 1 }, insertedContent: { text: "x" } }]
      }
    ],
    ["指摘の行と違う行の置き換え", [...REPLACEMENT, "deletedRegion", "startLine"], 1],
    ["列の付いた置き換え", [...REPLACEMENT, "deletedRegion", "startColumn"], 3],
    ["置き換える文の無い置き換え", [...REPLACEMENT, "insertedContent"], DELETE],
    ["説明の無い修正案", [...FIX, "description"], DELETE]
  ] as const)("%sは、指摘を残し、修正案の無い指摘として読む", (_name, path, replacement) => {
    const parsed = edited(FIXED, path, replacement)
    assert(parsed.ok)
    expect(parsed.run.findings.map((item) => [item.guid, item.fix])).toStrictEqual([[findingGuid(0), undefined]])
  })

  it.each([
    ["配列でないfixes", [...RESULT, "fixes"], "x", `${jsonPath([...RESULT, "fixes"])}: 配列ではありません`],
    [
      "オブジェクトでない置き換える文",
      [...REPLACEMENT, "insertedContent"],
      "x",
      `${jsonPath(REPLACEMENT)}.insertedContent: オブジェクトではありません`
    ],
    ["オブジェクトでない説明", [...FIX, "description"], "x", `${jsonPath(FIX)}.description: オブジェクトではありません`],
    ["場所の無い変更", [...CHANGE, "artifactLocation"], DELETE, `${jsonPath(CHANGE)}.artifactLocation: オブジェクトではありません`],
    [
      "範囲の外のファイルの変更",
      [...CHANGE, "artifactLocation", "index"],
      9,
      `${jsonPath(CHANGE)}.artifactLocation.index: artifactsの範囲の外です`
    ],
    ["置き換えの無い変更", [...CHANGE, "replacements"], DELETE, `${jsonPath(CHANGE)}.replacements: 配列ではありません`],
    ["範囲の無い置き換え", [...REPLACEMENT, "deletedRegion"], DELETE, `${jsonPath(REPLACEMENT)}.deletedRegion: オブジェクトではありません`],
    [
      "文字列でない置き換える文",
      [...REPLACEMENT, "insertedContent", "text"],
      1,
      `${jsonPath(REPLACEMENT)}.insertedContent.text: 文字列ではありません`
    ]
  ] as const)("%sを拒む", (_name, path, replacement, reason) => {
    expect(edited(FIXED, path, replacement)).toStrictEqual({ ok: false, reason })
  })
})

const twoRules = toRun({ kind: "paths", successful: true, criteria: ["naming", "perf"], files: ["a.c"], findings: [] })

describe("parseSarifのReviewdeskプロファイル", () => {
  const RUN_AT: ReadonlyArray<Key> = ["runs", 0]

  it.each([
    ["SARIFの版が2.1.0でない", [["version"], "2.0.0"], "version: 2.1.0ではありません"],
    [
      "形式の版が無い",
      [["properties", "reviewRun", "formatVersion"], DELETE],
      "properties.reviewRun.formatVersion: 1以上の整数ではありません"
    ],
    [
      "形式の版が新しい",
      [["properties", "reviewRun", "formatVersion"], 3],
      "properties.reviewRun.formatVersion: このReviewdeskが読めない形式のバージョンです(3)。読めるのは2だけです"
    ],
    [
      "形式の版が古い",
      [["properties", "reviewRun", "formatVersion"], 1],
      "properties.reviewRun.formatVersion: このReviewdeskが読めない形式のバージョンです(1)。読めるのは2だけです"
    ],
    ["実行が2つある", [["runs", 1], {}], "runs: 要素が1つではありません"],
    ["実行の起動が2つある", [[...RUN_AT, "invocations", 1], {}], "runs[0].invocations: 要素が1つではありません"],
    ["指摘の位置が2つある", [[...RESULT, "locations", 1], {}], "runs[0].results[0].locations: 要素が1つではありません"],
    ["列の数え方がUTF-16でない", [[...RUN_AT, "columnKind"], "unicodeCodePoints"], "runs[0].columnKind: utf16CodeUnitsではありません"],
    ["実行のguidが無い", [[...RUN_AT, "automationDetails", "guid"], DELETE], "runs[0].automationDetails.guid: 文字列ではありません"],
    [
      "実行のguidがUUID v4でない",
      [[...RUN_AT, "automationDetails", "guid"], "5f0c6f1e-8d2b-1c3a-9e7d-1a2b3c4d5e6f"],
      "runs[0].automationDetails.guid: 小文字の16進数のUUID v4(8-4-4-4-12の形で、3つ目の区切りが4で始まるもの)ではありません"
    ],
    [
      "終了が開始より前",
      [["runs", 0, "invocations", 0, "endTimeUtc"], "2000-01-01T00:00:00.000Z"],
      "runs[0].invocations[0].endTimeUtc: 開始の時刻(startTimeUtc)より前です"
    ],
    [
      "httpでもhttpsでもないinformationUri",
      [["runs", 0, "tool", "driver", "informationUri"], "file:///tool"],
      "runs[0].tool.driver.informationUri: httpかhttpsのURIではありません(file:///tool)"
    ],
    [
      "httpsで終わる別のスキームのhelpUri",
      [[...RULE, "helpUri"], "xhttps://example.com"],
      "runs[0].tool.driver.rules[0].helpUri: httpかhttpsのURIではありません(xhttps://example.com)"
    ],
    [
      "httpでもhttpsでもないhelpUri",
      [[...RULE, "helpUri"], "javascript:alert(1)"],
      "runs[0].tool.driver.rules[0].helpUri: httpかhttpsのURIではありません(javascript:alert(1))"
    ]
  ] as const)("%sSARIFを拒む", (_name, edit, reason) => {
    expect(editedAll(sampleRun, [edit])).toStrictEqual({ ok: false, reason })
  })

  it("観点のIDが空か、前の観点と同じ実行を拒む", () => {
    const RULES: ReadonlyArray<Key> = ["runs", 0, "tool", "driver", "rules"]
    expect([edited(twoRules, [...RULES, 0, "id"], ""), edited(twoRules, [...RULES, 1, "id"], "naming")]).toStrictEqual([
      { ok: false, reason: "runs[0].tool.driver.rules[0].id: 観点のidが空です" },
      { ok: false, reason: "runs[0].tool.driver.rules[1].id: 前の観点と同じidです(naming)" }
    ])
  })
})

describe("parseSarifのReviewdeskプロファイルで読む形", () => {
  it("httpのURIを受け付ける", () => {
    const parsed = editedAll(sampleRun, [
      [["runs", 0, "tool", "driver", "informationUri"], "http://example.com/tool"],
      [[...RULE, "helpUri"], "http://example.com/rules/naming"]
    ])

    assert(parsed.ok)
    expect([parsed.run.tool.informationUri, parsed.run.rules[0]?.helpUri]).toStrictEqual([
      "http://example.com/tool",
      "http://example.com/rules/naming"
    ])
  })

  it("誤りが2つ以上あれば、1行に1つずつ挙げる", () => {
    expect(
      editedAll(twoRules, [
        [["runs", 0, "tool", "driver", "informationUri"], "ftp://example.com"],
        [["runs", 0, "tool", "driver", "rules", 1, "id"], "naming"]
      ])
    ).toStrictEqual({
      ok: false,
      reason: [
        "runs[0].tool.driver.informationUri: httpかhttpsのURIではありません(ftp://example.com)",
        "runs[0].tool.driver.rules[1].id: 前の観点と同じidです(naming)"
      ].join("\n")
    })
  })

  it("観点フォルダのある実行で、helpにmarkdownの無い観点は、観点の文書の無い観点として読む", () => {
    const parsed = edited(twoRules, ["runs", 0, "tool", "driver", "rules", 0, "help"], { text: "説明" })
    assert(parsed.ok)
    expect(parsed.run.criteria?.documents.map((document) => document.ruleId)).toStrictEqual(["perf"])
  })

  it("観点フォルダの無い実行では、観点のIDをパスとして確かめない", () => {
    const parsed = editedAll(twoRules, [
      [["runs", 0, "originalUriBaseIds"], DELETE],
      [["runs", 0, "tool", "driver", "rules", 0, "id"], "../naming"]
    ])

    assert(parsed.ok)
    expect(parsed.run.rules.map((rule) => rule.id)).toStrictEqual(["../naming", "perf"])
  })

  it("ツールのバージョン、観点の説明、helpの無い観点を読み、観点の名前にIDを使う", () => {
    const parsed = editedAll(sampleRun, [
      [["runs", 0, "tool", "driver", "version"], DELETE],
      [["runs", 0, "tool", "driver", "fullName"], DELETE],
      [[...RULE, "shortDescription"], DELETE],
      [[...RULE, "fullDescription"], DELETE],
      [[...RULE, "help"], DELETE]
    ])

    assert(parsed.ok)
    expect([parsed.run.tool, parsed.run.rules, parsed.run.rules.map(ruleLabel)]).toStrictEqual([
      { name: "reviewdesk" },
      [{ id: "naming", helpUri: "https://example.com/rules/naming" }],
      ["naming"]
    ])
  })
})

describe("parseSarifの観点フォルダ", () => {
  const paths = toRun({ kind: "paths", successful: true, criteria: ["naming"], files: ["a.c"], findings: [] })
  const CRITERIA: ReadonlyArray<Key> = ["runs", 0, "originalUriBaseIds", "CRITERIA"]

  it("観点フォルダをoriginalUriBaseIdsのCRITERIAに書き、BEFOREの無い実行をパスのレビューとして読む", () => {
    expect(toSarif(paths).runs[0]?.originalUriBaseIds).toStrictEqual({ CRITERIA: { uri: "review-criteria/", uriBaseId: "%SRCROOT%" } })

    const parsed = parseSarif(renderSarif(paths))
    assert(parsed.ok)
    expect([parsed.run.kind, parsed.run.criteria?.folder]).toStrictEqual(["paths", "review-criteria"])
  })

  it("観点フォルダのuriのパーセントエンコードを戻し、末尾の/を除いて読む", () => {
    const parsed = edited(paths, [...CRITERIA, "uri"], "docs/review%20criteria/")
    assert(parsed.ok)
    expect(parsed.run.criteria?.folder).toBe("docs/review criteria")
  })

  it("終えていない観点の知らせの無い実行は、すべての観点を終えた実行として読む", () => {
    const parsed = edited(paths, ["runs", 0, "invocations", 0, "toolExecutionNotifications"], DELETE)
    assert(parsed.ok)
    expect(parsed.run.criteria?.unfinished).toStrictEqual([])
  })

  it("rulesに無い観点の、終えていない観点の知らせを拒む", () => {
    const unfinished = toRun({ kind: "paths", successful: false, criteria: ["naming"], files: ["a.c"], findings: [] })

    expect(
      editedAll(unfinished, [
        [[...NOTIFICATION, "associatedRule", "index"], DELETE],
        [[...NOTIFICATION, "associatedRule", "id"], "perf"]
      ])
    ).toStrictEqual({
      ok: false,
      reason: `${jsonPath([...NOTIFICATION, "associatedRule", "id"])}: tool.driver.rulesにありません(perf)`
    })

    const brokenIndex = edited(unfinished, [...NOTIFICATION, "associatedRule", "index"], "x")
    assert(!brokenIndex.ok)
    expect(brokenIndex.reason.startsWith(`${jsonPath([...NOTIFICATION, "associatedRule", "index"])}: `)).toBe(true)
  })

  it("CRITERIAの無い実行を、観点の文書の無い実行として読み、観点をrulesから読む", () => {
    const parsed = edited(paths, CRITERIA, DELETE)
    assert(parsed.ok)
    expect([parsed.run.criteria, parsed.run.rules.map((rule) => rule.id)]).toStrictEqual([undefined, ["naming"]])
  })

  it("CRITERIAの無い実行で、終えていない観点の知らせを拒む", () => {
    const unfinished = toRun({ kind: "paths", successful: false, criteria: ["naming"], files: ["a.c"], findings: [] })
    expect(edited(unfinished, CRITERIA, DELETE)).toStrictEqual({
      ok: false,
      reason:
        "runs[0].invocations[0].toolExecutionNotifications: originalUriBaseIds.CRITERIAの無い実行に、終えていない観点の知らせがあります"
    })
  })

  it.each([
    [CRITERIA, "x", "runs[0].originalUriBaseIds.CRITERIA: オブジェクトではありません"],
    [[...CRITERIA, "uri"], DELETE, "runs[0].originalUriBaseIds.CRITERIA.uri: 文字列ではありません"],
    [
      [...CRITERIA, "uri"],
      "../criteria/",
      "runs[0].originalUriBaseIds.CRITERIA.uri: ワークスペースの中のフォルダを指す相対パスではありません(../criteria)"
    ]
  ] as const)("観点フォルダが壊れているか、ワークスペースの外を指す実行を拒む(%j)", (path, replacement, reason) => {
    expect(edited(paths, path, replacement)).toStrictEqual({ ok: false, reason })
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

const brokenReply: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]> = [
  [[...RESULT, "properties", "reviewRun", "replies"], "x"],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "timeUtc"], DELETE],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "author"], DELETE],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "author", "name"], ""],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "author", "name"], 1],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "timeUtc"], "2026-12-12 01:00:00"],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "author", "kind"], "bot"],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "message"], DELETE],
  [[...RESULT, "suppressions", 0, "justification"], DELETE],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "id"], 1],
  [[...RESULT, "properties", "reviewRun", "replies", 0, "id"], "x"]
]

describe("parseSarifの返信の誤りの場所", () => {
  it.each(brokenReply.map(([path, replacement]) => [jsonPath(path), path, replacement] as const))(
    "返信のある指摘で%sが壊れていれば、その場所を理由の先頭に書く",
    (name, path, replacement) => {
      const parsed = edited(REPLIED, path, replacement)
      assert(!parsed.ok)
      expect(parsed.reason.slice(0, name.length + 2)).toBe(`${name}: `)
    }
  )

  const REPLY_AT = "runs[0].results[0].properties.reviewRun.replies[0]"

  it.each([
    [[...RESULT, "suppressions", 0, "kind"], "inSource"],
    [[...RESULT, "suppressions", 0, "status"], "underReview"]
  ] as const)("予定なしとしてクローズした指摘で、Reviewdeskの抑制が無ければ拒む(%j)", (path, replacement) => {
    expect(edited(REPLIED, path, replacement)).toStrictEqual({
      ok: false,
      reason: "runs[0].results[0].suppressions: 最後に予定なしとしてクローズした返信の理由と一致する抑制要素が1件ではありません"
    })
  })

  it("suppressionsの無い指摘を、抑制の無い指摘として読む", () => {
    const parsed = edited(sampleRun, [...RESULT, "suppressions"], DELETE)
    assert(parsed.ok)
    expect(parsed.run.findings[0]?.replies).toStrictEqual([])
  })

  it("Reviewdeskが管理しない抑制は、返信の無い指摘にあっても読む", () => {
    const parsed = parseEdited([...RESULT, "suppressions"], [{ kind: "inSource", status: "accepted" }])
    assert(parsed.ok)
    expect(parsed.run.findings[0]?.replies).toStrictEqual([])
  })

  it("Reviewdeskの抑制が、予定なしとしてクローズしていない指摘にあれば拒む", () => {
    expect(parseEdited([...RESULT, "suppressions"], [{ kind: "external", status: "accepted", justification: "x" }])).toStrictEqual({
      ok: false,
      reason: "runs[0].results[0].suppressions: 予定なしとしてクローズしていない指摘に抑制があります"
    })
  })

  it.each([
    [
      "エージェントが予定なしとしてクローズした返信",
      [...RESULT, "properties", "reviewRun", "replies", 0, "author", "kind"],
      "agent",
      `${REPLY_AT}.state: エージェントの返信では、状態をnot_plannedにできません。予定なしとしてクローズすると決めるのは利用者だけです`
    ],
    [
      "空白だけの理由",
      [...RESULT, "properties", "reviewRun", "replies", 0, "message", "text"],
      " \n",
      `${REPLY_AT}.message.text: 予定なしとしてクローズする理由が空です`
    ],
    [
      "SARIFの日時の形でない時刻",
      [...RESULT, "properties", "reviewRun", "replies", 0, "timeUtc"],
      "2026-12-12T10:00:00+09:00",
      `${REPLY_AT}.timeUtc: UTCの日時(2026-12-13T07:35:03.000Zの形)ではありません(2026-12-12T10:00:00+09:00)`
    ],
    [
      "空白だけの名前",
      [...RESULT, "properties", "reviewRun", "replies", 0, "author", "name"],
      "　",
      `${REPLY_AT}.author.name: 書いた人の名前が空です`
    ]
  ] as const)("%sを持つ実行を拒む", (_name, path, replacement, reason) => {
    expect(edited(REPLIED, path, replacement)).toStrictEqual({ ok: false, reason })
  })
})

describe("parseSarifの返信のidと履歴", () => {
  it("同じ指摘に同じidの返信が2つある実行を拒む", () => {
    const twice = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["src/app/main.c"],
      findings: [
        {
          ...finding(0),
          replies: [
            { agent: false, text: "a", state: undefined },
            { agent: false, text: "b", state: undefined }
          ]
        }
      ]
    })

    const REPLIES: ReadonlyArray<Key> = [...RESULT, "properties", "reviewRun", "replies"]

    expect(edited(twice, [...REPLIES, 1, "id"], twice.findings[0]?.replies[0]?.id)).toStrictEqual({
      ok: false,
      reason: "runs[0].results[0].properties.reviewRun.replies[1].id: 前の返信と同じidです"
    })
  })

  it("取り込みで並んだ、同じ状態への返信の続く履歴は読む", () => {
    const run = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["src/app/main.c"],
      findings: [
        {
          ...finding(0),
          replies: [
            { agent: true, text: "直した。", state: "completed" },
            { agent: false, text: "", state: "completed" },
            { agent: false, text: "", state: "open" },
            { agent: true, text: "", state: "open" }
          ]
        }
      ]
    })

    expect(parseSarif(renderSarif(run))).toStrictEqual({ ok: true, run })
  })
})

describe("parseSarifの誤りの場所", () => {
  const broken: ReadonlyArray<readonly [ReadonlyArray<Key>, unknown]> = [
    [["runs"], DELETE],
    [["runs", 0, "tool", "driver"], "x"],
    [["runs", 0, "tool", "driver", "name"], DELETE],
    [["runs", 0, "tool", "driver", "version"], 1],
    [[...RULE, "id"], DELETE],
    [[...RULE, "shortDescription"], "x"],
    [[...RULE, "fullDescription"], "x"],
    [[...RULE, "helpUri"], 1],
    [[...RULE, "help"], "x"],
    [[...RULE, "help", "markdown"], 1],
    [["runs", 0, "invocations"], "x"],
    [["runs", 0, "invocations", 0], "x"],
    [["runs", 0, "invocations", 0, "startTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "endTimeUtc"], DELETE],
    [["runs", 0, "invocations", 0, "startTimeUtc"], "2026-12-13 07:35:03"],
    [["runs", 0, "invocations", 0, "endTimeUtc"], "2026-12-13T16:35:03+09:00"],
    [["runs", 0, "invocations", 0, "executionSuccessful"], "yes"],
    [["runs", 0, "invocations", 0, "toolExecutionNotifications"], "x"],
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
    [[...LOCATION, "region", "endColumn"], "9"],
    [[...RESULT, "guid"], DELETE],
    [[...RESULT, "suppressions"], "x"],
    [[...LOCATION, "artifactLocation", "uri"], "%zz"],
    [[...RESULT, "ruleIndex"], "x"],
    [["runs", 0, "tool", "driver", "informationUri"], 1],
    [[...LOCATION, "artifactLocation", "uri"], 1],
    [[...LOCATION, "artifactLocation", "uriBaseId"], 1],
    [["properties"], DELETE],
    [["properties", "reviewRun"], DELETE]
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
      edited(run, [...NOTIFICATION, "associatedRule", "id"], ""),
      edited(run, [...NOTIFICATION, "associatedRule", "index"], 5)
    ]).toStrictEqual([
      { ok: false, reason: "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule: オブジェクトではありません" },
      { ok: false, reason: "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule.id: 空の文字列です" },
      {
        ok: false,
        reason: "runs[0].invocations[0].toolExecutionNotifications[0].associatedRule.index: tool.driver.rulesのnamingを指していません"
      }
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

describe("parseSarifの対象の包含判定", () => {
  it("フォルダ名と同じ文字列で始まる別のパスは、そのフォルダの中とみなさない", () => {
    const prefixed: ReviewRun = {
      ...sampleRun,
      kind: "paths",
      targets: [
        { path: "src", directory: true },
        { path: "src-extra/a.c", directory: false }
      ],
      files: ["src/app/main.c", "src-extra/a.c"]
    }

    expect(parseSarif(renderSarif(prefixed))).toMatchObject({
      ok: true,
      run: {
        targets: [
          { path: "src", directory: true },
          { path: "src-extra/a.c", directory: false }
        ]
      }
    })
  })
})
