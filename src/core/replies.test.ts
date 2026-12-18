import { Result } from "effect"
import { assert, describe, expect, it } from "vitest"
import { contentsOf, findingGuid, replyFrom, RUN_GUID, sampleRun, toRun } from "../layers/test/runs.ts"
import type { Reply, ReplyInput } from "./finding-response.ts"
import { array, object, parseJson, type JsonObject } from "./json-reader.ts"
import { parseSarif } from "./parse-run.ts"
import { addReply, findingViews, mergeReplies, openCount } from "./replies.ts"
import { notPlannedReason, renderSarif, replyJson, stateOf, suppressionsJson, type ReviewRun } from "./review-run.ts"

const finding = (level: "error" | "warning" | "note") => ({
  criterion: 0,
  file: 0,
  level,
  message: "m",
  startLine: 1,
  lines: 0,
  startColumn: undefined,
  width: undefined
})

const threeLevels = toRun({
  kind: "paths",
  successful: true,
  criteria: ["naming"],
  files: ["src/app/main.c"],
  findings: [finding("error"), finding("warning"), finding("note")]
})

const completing: ReplyInput = {
  id: "a0000000-0000-4000-8000-000000000001",
  time: "2026-12-13T01:00:00.000Z",
  author: { name: "GitHub Copilot", kind: "agent" },
  action: "complete",
  text: "直した。"
}

const dismissing: ReplyInput = {
  id: "a0000000-0000-4000-8000-000000000002",
  time: "2026-12-13T04:00:00.000Z",
  author: { name: "suzuki", kind: "person" },
  action: "dismiss",
  text: "仕様どおり。"
}

const reopening: ReplyInput = {
  id: "a0000000-0000-4000-8000-000000000003",
  time: "2026-12-13T05:00:00.000Z",
  author: { name: "suzuki", kind: "person" },
  action: "reopen",
  text: "やはり直す。"
}

const commenting: ReplyInput = {
  id: "a0000000-0000-4000-8000-000000000004",
  time: "2026-12-13T00:30:00.000Z",
  author: { name: "tanaka", kind: "person" },
  action: "comment",
  text: "どの変数のこと？"
}

const completed = replyFrom(completing)
const notPlanned = replyFrom(dismissing)
const reopened = replyFrom(reopening)
const comment = replyFrom(commenting)

const answeredSample = (replies: ReadonlyArray<Reply>): string =>
  renderSarif({ ...sampleRun, findings: sampleRun.findings.map((sample) => ({ ...sample, replies })) })

const read = (text: string): ReviewRun => {
  const parsed = parseSarif(text)
  assert(parsed.ok)

  return parsed.run
}

const added = (text: string, guid: string, input: ReplyInput): string => Result.getOrThrow(addReply(text, guid, input)).text

const runOf = (text: string): { readonly log: JsonObject; readonly run: JsonObject; readonly results: ReadonlyArray<JsonObject> } =>
  Result.getOrThrow(
    Result.gen(function* () {
      const log = yield* object(yield* parseJson(text, "結果ファイル"), "結果ファイル")
      const run = yield* object((yield* array(log["runs"], "runs"))[0], "runs[0]")
      const results = yield* Result.all((yield* array(run["results"], "results")).map((result) => object(result, "result")))

      return { log, run, results }
    })
  )

const logOf = (text: string): JsonObject => runOf(text).log

const resultsOf = (text: string): ReadonlyArray<JsonObject> => runOf(text).results

const withoutResults = (text: string): JsonObject => {
  const {
    log,
    run: { results: _results, ...run }
  } = runOf(text)

  return { ...log, runs: [run] }
}

const edit = (text: string, change: (parts: ReturnType<typeof runOf>) => JsonObject): string => JSON.stringify(change(runOf(text)))

const rawRepliesIn = (result: JsonObject): ReadonlyArray<JsonObject> =>
  Result.getOrThrow(
    Result.gen(function* () {
      const properties = yield* object(result["properties"], "properties")
      const reviewRun = yield* object(properties["reviewRun"], "reviewRun")

      return yield* Result.all((yield* array(reviewRun["replies"], "replies")).map((reply) => object(reply, "reply")))
    })
  )

const withoutProperties = ({ properties: _properties, ...result }: JsonObject): JsonObject => result

const withExtra = (text: string, extra: JsonObject) =>
  edit(text, ({ log, run, results }) => ({
    ...log,
    runs: [
      {
        ...run,
        results: results.map((result) => ({
          ...result,
          properties: { reviewRun: { replies: rawRepliesIn(result).map((reply) => Object.assign({}, reply, extra)) } }
        }))
      }
    ]
  }))

describe("addReply", () => {
  const sample = renderSarif(sampleRun)
  const guid = findingGuid(0)

  it("返信を指摘に足し、時刻の順で最後に状態を変えた返信を指摘の状態にする", () => {
    const dismissingLater = { ...dismissing, id: "a0000000-0000-4000-8000-000000000006", time: "2026-12-13T06:00:00.000Z" }
    const run = read(added(added(added(added(sample, guid, commenting), guid, completing), guid, reopening), guid, dismissingLater))
    const target = run.findings[0]
    assert(target !== undefined)

    expect(target.replies).toEqual([comment, completed, reopened, replyFrom(dismissingLater)])
    expect(stateOf(target)).toBe("not_planned")
    expect(notPlannedReason(target)).toBe("仕様どおり。")
  })

  it("予定なしとしてクローズした時だけ、理由を抑制としてsuppressionsに書く", () => {
    const notPlannedText = added(sample, guid, dismissing)
    expect(resultsOf(notPlannedText).map((result) => result["suppressions"])).toEqual([
      [{ kind: "external", status: "accepted", justification: "仕様どおり。" }]
    ])

    expect(resultsOf(added(notPlannedText, guid, reopening)).map((result) => result["suppressions"])).toEqual([[]])
  })

  it("返信と抑制のほかは、結果ファイルを変えない", () => {
    const after = added(sample, guid, completing)

    expect(withoutResults(after)).toEqual(withoutResults(sample))
    expect(resultsOf(after).map((result) => withoutProperties(result))).toEqual(
      resultsOf(sample).map((result) => withoutProperties(result))
    )
  })

  it("返信の宛先でない指摘は、結果ファイルの中で1文字も変えない", () => {
    const text = renderSarif(threeLevels)

    expect(resultsOf(added(text, findingGuid(1), completing))).toEqual([resultsOf(text)[0], expect.anything(), resultsOf(text)[2]])
  })
})

describe("addReplyの残す項目", () => {
  const sample = renderSarif(sampleRun)
  const guid = findingGuid(0)

  it("結果ファイルと指摘の独自の項目を残す", () => {
    const extended = edit(sample, ({ log, run, results }) => ({
      ...log,
      x: 1,
      runs: [
        { ...run, x: 2, results: results.map((result) => ({ ...result, x: 3, properties: { tags: ["x"], reviewRun: { note: "y" } } })) }
      ]
    }))

    const after = logOf(added(added(extended, guid, commenting), guid, completing))

    expect(after).toMatchObject({
      x: 1,
      runs: [
        {
          x: 2,
          results: [{ x: 3, properties: { tags: ["x"], reviewRun: { note: "y", replies: [replyJson(comment), replyJson(completed)] } } }]
        }
      ]
    })
  })

  it("suppressionsの無い指摘には、抑制の要る返信を足した時だけsuppressionsを書く", () => {
    const bare = edit(sample, ({ log, run, results }) => ({
      ...log,
      runs: [{ ...run, results: results.map(({ suppressions: _suppressions, ...result }) => result) }]
    }))

    expect(resultsOf(added(bare, guid, commenting)).map((result) => "suppressions" in result)).toStrictEqual([false])
    expect(resultsOf(added(bare, guid, dismissing)).map((result) => result["suppressions"])).toStrictEqual([
      [{ kind: "external", status: "accepted", justification: "仕様どおり。" }]
    ])
  })

  it("既にある返信の独自の項目と、Reviewdeskが書いたのでない抑制を残す", () => {
    const foreign = { kind: "inSource", status: "accepted", justification: "コードの中で抑制した" }

    const extended = edit(added(sample, guid, commenting), ({ log, run, results }) => ({
      ...log,
      runs: [
        {
          ...run,
          results: results.map((result) => ({
            ...result,
            suppressions: [foreign],
            properties: { reviewRun: { replies: [{ ...replyJson(comment), x: "残す" }] } }
          }))
        }
      ]
    }))

    const [result] = resultsOf(added(extended, guid, dismissing))

    expect(result).toMatchObject({
      suppressions: [foreign, { kind: "external", status: "accepted", justification: "仕様どおり。" }],
      properties: { reviewRun: { replies: [{ ...replyJson(comment), x: "残す" }, replyJson(notPlanned)] } }
    })
  })

  it("Reviewdeskが読まない形の修正案は、修正案の無い指摘として読み、返信を足しても結果ファイルに残す", () => {
    const fixes = [
      { description: { text: "2つ目のファイルも直す" }, artifactChanges: [] },
      { description: { text: "もう1つの修正案" }, artifactChanges: [] }
    ]

    const extended = edit(sample, ({ log, run, results }) => ({
      ...log,
      runs: [{ ...run, results: results.map((result) => ({ ...result, fixes })) }]
    }))

    const after = added(extended, guid, completing)

    expect([read(extended).findings[0]?.fix, resultsOf(after)[0]?.["fixes"]]).toStrictEqual([undefined, fixes])
  })

  it("指摘のreviewRunがオブジェクトでなければ、返信の列だけを持つオブジェクトに置き換える", () => {
    const odd = edit(sample, ({ log, run, results }) => ({
      ...log,
      runs: [{ ...run, results: results.map((result) => ({ ...result, properties: { reviewRun: "x" } })) }]
    }))

    expect(resultsOf(added(odd, guid, completing))[0]).toMatchObject({ properties: { reviewRun: { replies: [replyJson(completed)] } } })
    expect(resultsOf(added(odd, guid, completing))[0]).not.toHaveProperty("properties.reviewRun.0")
  })

  it("書き換えた文と、その文を読んだ実行と、足した返信を返す", () => {
    const rewritten = Result.getOrThrow(addReply(sample, guid, completing))

    expect(rewritten.run).toEqual(read(rewritten.text))
    expect(rewritten.reply).toStrictEqual(completed)
  })
})

describe("addReplyの書かない返信", () => {
  const sample = renderSarif(sampleRun)
  const guid = findingGuid(0)

  it("同じ指摘に同じidの返信があれば足さない", () => {
    const commented = added(sample, guid, commenting)

    expect(addReply(commented, guid, { ...completing, id: commenting.id })).toStrictEqual(
      Result.fail({ kind: "InvalidResult", reason: `id: この指摘には同じidの返信があります(${commenting.id})` })
    )
  })

  it("結果ファイルに無いguidには返信を足さない", () => {
    expect(addReply(sample, findingGuid(5), completing)).toStrictEqual(
      Result.fail({ kind: "InvalidResult", reason: `guid: 結果ファイルにこの指摘がありません(${findingGuid(5)})` })
    )
  })

  it("理由の無い予定なしとしてのクローズは書かない", () => {
    expect(addReply(sample, guid, { ...dismissing, text: " " })).toStrictEqual(Result.fail({ kind: "EmptyText", action: "dismiss" }))
  })

  it("エージェントの予定なしとしてのクローズは書かない", () => {
    expect(addReply(sample, guid, { ...dismissing, author: { name: "GitHub Copilot", kind: "agent" } })).toStrictEqual(
      Result.fail({ kind: "AgentCannotDismiss" })
    )
  })

  it("今の状態から移れない状態には変えない", () => {
    const closed = added(sample, guid, completing)

    expect([
      addReply(sample, guid, reopening),
      addReply(closed, guid, { ...completing, id: "a0000000-0000-4000-8000-000000000005" }),
      addReply(closed, guid, dismissing)
    ]).toStrictEqual([
      Result.fail({ kind: "InvalidTransition", from: "open", action: "reopen" }),
      Result.fail({ kind: "InvalidTransition", from: "completed", action: "complete" }),
      Result.fail({ kind: "InvalidTransition", from: "completed", action: "dismiss" })
    ])
  })

  it("最後の返信より前の時刻の返信は足さず、同じ時刻の返信は足す", () => {
    const commented = added(sample, guid, completing)
    const earlier = { ...commenting, time: "2026-12-13T00:59:59.999Z" }
    const sameTime = { ...commenting, time: completing.time }

    expect([addReply(commented, guid, earlier), Result.isSuccess(addReply(commented, guid, sameTime))]).toStrictEqual([
      Result.fail({ kind: "BeforeLastReply", time: earlier.time, last: completing.time }),
      true
    ])
  })

  it("読めない結果ファイルには返信を足さず、結果ファイルのどこが読めないかを返す", () => {
    const notJson = Result.getOrThrow(Result.flip(parseJson("{", "結果ファイル")))

    expect([addReply("{", guid, completing), addReply("1", guid, completing)]).toStrictEqual([
      Result.fail({ kind: "InvalidResult", reason: notJson }),
      Result.fail({ kind: "InvalidResult", reason: "結果ファイル: オブジェクトではありません" })
    ])
  })
})

describe("mergeReplies", () => {
  const sample = renderSarif(sampleRun)
  const guid = findingGuid(0)

  it("idの違う返信は両方残し、同じidで同じ中身の返信は1つにして、時刻とidの順に並べる", () => {
    const local = added(added(sample, guid, commenting), guid, dismissing)
    const incoming = added(added(sample, guid, commenting), guid, completing)
    const target = Result.getOrThrow(mergeReplies(local, incoming)).run.findings[0]
    assert(target !== undefined)

    expect(target.replies).toEqual([comment, completed, notPlanned])
    expect(stateOf(target)).toBe("not_planned")
  })

  it("同じ時刻の返信はidの順に並べ、秒の小数の有無が違っても時刻の順に並べる", () => {
    const sameTime = replyFrom({ ...completing, id: "00000000-0000-4000-8000-000000000001", text: "先に並ぶ返信" })
    const whole = replyFrom({ ...commenting, id: "b0000000-0000-4000-8000-000000000001", time: "2026-12-13T04:00:01Z" })
    const fraction = replyFrom({ ...commenting, id: "b0000000-0000-4000-8000-000000000002", time: "2026-12-13T04:00:01.500Z" })
    const merged = mergeReplies(answeredSample([fraction, completed]), answeredSample([whole, sameTime]))

    expect(Result.getOrThrow(merged).run.findings[0]?.replies).toEqual([sameTime, completed, whole, fraction])
  })

  it("状態の移り方を確かめ直さず、両方で状態を変えた返信も残し、時刻とidの順で最後に状態を変えた返信を状態にする", () => {
    const again = replyFrom({ ...completing, id: "c0000000-0000-4000-8000-000000000001", time: "2026-12-13T01:30:00.000Z" })
    const target = Result.getOrThrow(mergeReplies(answeredSample([completed]), answeredSample([again]))).run.findings[0]
    assert(target !== undefined)

    expect([target.replies, stateOf(target)]).toStrictEqual([[completed, again], "completed"])
  })

  it("同じidで中身の違う返信は、競合として合わせない", () => {
    const changed = replyFrom({ ...commenting, text: "書き換えた返信" })

    expect(mergeReplies(answeredSample([comment]), answeredSample([changed]))).toStrictEqual(
      Result.fail(`runs[0].results[0].properties.reviewRun.replies: 同じidで中身の違う返信があります(${commenting.id})`)
    )
  })
})

describe("mergeRepliesの独自の項目と、合わせない結果ファイル", () => {
  const sample = renderSarif(sampleRun)

  it("両方の返信の独自の項目を残し、同じidの返信は手元の項目を使う", () => {
    const local = withExtra(answeredSample([comment]), { local: true })
    const incoming = withExtra(answeredSample([comment, completed]), { incoming: true })

    expect(resultsOf(Result.getOrThrow(mergeReplies(local, incoming)).text)[0]).toMatchObject({
      properties: {
        reviewRun: {
          replies: [
            { ...replyJson(comment), local: true },
            { ...replyJson(completed), incoming: true }
          ]
        }
      }
    })
  })

  it("automationDetails.guidが違えば、別の実行の結果ファイルとして合わせない", () => {
    const other = sample.replace(RUN_GUID, "6f9619ff-8b86-4d01-b42d-00c04fc964ff")

    expect(mergeReplies(sample, other)).toStrictEqual(Result.fail("runs[0].automationDetails.guid: 別の実行の結果ファイルです"))
  })

  it("automationDetails.guidが同じでも、指摘、位置、文、スナップショットのどれかが違えば合わせない", () => {
    const changes = [
      sample.replace(findingGuid(0), findingGuid(7)),
      sample.replace("変数名tmp2は役割が読み取れない。", "書き換えた指摘"),
      sample.replace('"startLine": 42', '"startLine": 43'),
      sample.replace("line 42", "line 4x")
    ]

    expect(changes.map((other) => mergeReplies(sample, other))).toStrictEqual(
      changes.map(() =>
        Result.fail("取り込む結果ファイル: 返信と状態のほかに、指摘、位置、文、スナップショットのどれかが手元の結果ファイルと違います")
      )
    )
  })

  it("読めない結果ファイルは、手元と取り込む側のどちらかを書いて合わせない", () => {
    expect([mergeReplies("{", sample), mergeReplies(sample, "{")].map((merged) => Result.flip(merged))).toStrictEqual([
      Result.succeed(expect.stringMatching(/^手元の結果ファイル: /u)),
      Result.succeed(expect.stringMatching(/^取り込む結果ファイル: /u))
    ])
  })

  it("対応していないformatVersionの結果ファイルは、手元でも取り込む側でも合わせない", () => {
    const future = sample.replace('"formatVersion": 2', '"formatVersion": 3')

    expect([mergeReplies(future, sample), mergeReplies(sample, future)].map((merged) => Result.isFailure(merged))).toStrictEqual([
      true,
      true
    ])
  })
})

describe("openCount", () => {
  const text = renderSarif(threeLevels)

  it("対応を求めるのはerrorとwarningで、noteは数えない", () => {
    expect(openCount(read(text))).toBe(2)
  })

  it("クローズした指摘は数えない", () => {
    const answered = added(added(text, findingGuid(0), completing), findingGuid(1), dismissing)

    expect(openCount(read(answered))).toBe(0)
  })

  it("再オープンした指摘はまた数える", () => {
    const answered = added(added(text, findingGuid(0), completing), findingGuid(0), reopening)

    expect(openCount(read(answered))).toBe(2)
  })
})

describe("指摘の状態", () => {
  it("状態を変えない返信は、その前の状態を保つ", () => {
    expect([stateOf({ replies: [] }), stateOf({ replies: [notPlanned, comment] })]).toStrictEqual(["open", "not_planned"])
  })

  it("予定なしとしてクローズした理由は、今の状態がクローズ(予定なし)の時だけある", () => {
    expect([notPlannedReason({ replies: [notPlanned, comment] }), notPlannedReason({ replies: [notPlanned, reopened] })]).toStrictEqual([
      "仕様どおり。",
      undefined
    ])
    expect([
      suppressionsJson({ replies: [completed] }),
      suppressionsJson({
        replies: [notPlanned, replyFrom({ ...dismissing, id: "f0000000-0000-4000-8000-000000000001", text: "最後の理由" })]
      })
    ]).toStrictEqual([[], [{ kind: "external", status: "accepted", justification: "最後の理由" }]])
  })
})

describe("findingViews", () => {
  const spanning = toRun({
    kind: "paths",
    successful: true,
    criteria: ["naming"],
    files: ["src/app/main.c"],
    findings: [finding("error"), { ...finding("note"), startLine: 3, lines: 2 }]
  })

  it("指摘ごとに、ファイル、行の範囲、観点、重さ、文、状態、返信を並べる", () => {
    const answered = read(added(added(renderSarif(spanning), findingGuid(0), commenting), findingGuid(0), dismissing))

    expect(findingViews(answered)).toStrictEqual([
      {
        guid: findingGuid(0),
        file: "src/app/main.c",
        workspaceFile: "src/app/main.c",
        startLine: 1,
        endLine: 1,
        criterion: "naming",
        level: "error",
        message: "m",
        state: "not_planned",
        reason: dismissing.text,
        requiresAction: false,
        replies: [comment, notPlanned]
      },
      {
        guid: findingGuid(1),
        file: "src/app/main.c",
        workspaceFile: "src/app/main.c",
        startLine: 3,
        endLine: 5,
        criterion: "naming",
        level: "note",
        message: "m",
        state: "open",
        requiresAction: false,
        replies: []
      }
    ])
  })

  const diffRun = (afterRevision: boolean) =>
    toRun({
      kind: "diff",
      successful: true,
      criteria: ["naming"],
      files: ["src/app/main.c"],
      afterRevision,
      workingTree: "packages/app",
      findings: [finding("error")]
    })

  it("差分のレビューで変更後が作業ツリーなら、作業ツリーのルートから辿ったワークスペースのファイルを示す", () => {
    const [view] = findingViews(read(renderSarif(diffRun(false))))

    expect([view?.file, view?.workspaceFile]).toStrictEqual(["src/app/main.c", "packages/app/src/app/main.c"])
  })

  it("差分のレビューで変更後がコミットかリビジョンなら、ワークスペースのファイルを示さない", () => {
    const [view] = findingViews(read(renderSarif(diffRun(true))))

    expect(view).not.toHaveProperty("workspaceFile")
  })

  it("今のファイルを渡すと、指摘の行が今のファイルのどこにあるか、古い指摘か、ファイルが消えたかを示す", () => {
    const run = read(renderSarif(threeLevels))
    const anchors = (current?: string) => findingViews(run, new Map([["src/app/main.c", current]]))[0]?.anchor

    const [first] = contentsOf("src/app/main.c").split("\n")

    expect(anchors(`${first}\n`)).toStrictEqual({ kind: "current", startLine: 1, endLine: 1 })
    expect(anchors(`#include <stdio.h>\n${first}\n`)).toStrictEqual({ kind: "current", startLine: 2, endLine: 2 })
    expect(anchors("// 書き換えた\n")).toStrictEqual({ kind: "outdated" })
    expect(anchors()).toStrictEqual({ kind: "deleted" })
    expect(findingViews(run, new Map([["src/other.c", ""]]))[0]).not.toHaveProperty("anchor")
  })

  it("オープンのerrorとwarningには対応を求める", () => {
    expect(findingViews(read(renderSarif(threeLevels))).map((view) => view.requiresAction)).toStrictEqual([true, true, false])
  })
})

describe("findingViewsの修正案", () => {
  it("修正案のある指摘は修正案も示す", () => {
    const fixed = toRun({
      kind: "paths",
      successful: true,
      criteria: ["naming"],
      files: ["src/app/main.c"],
      findings: [{ ...finding("error"), fix: { description: "消す", lines: 0 } }]
    })

    expect(findingViews(read(renderSarif(fixed)))[0]?.fix).toStrictEqual({ description: "消す", lines: [] })
  })
})
