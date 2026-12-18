import { differs, pass, violation } from "@tanstack/oracles"
import { Result } from "effect"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { observeOutcome, oracleProperty } from "../layers/test/oracles.ts"
import { ALLOWED_CASES, labeled, REFUSED_CASES, RESPONSE_AUTHORS, RESPONSE_CASES, RESPONSE_TEXT } from "../layers/test/response-matrix.ts"
import { findingGuid, rawRun, sampleRun, sampleSarif, toRun, type RawRun } from "../layers/test/runs.ts"
import { addReply, mergeReplies, openCount, parseRunLog, replyIdFrom } from "./replies.ts"
import { notPlannedReason, renderSarif, replyJson, stateOf, suppressionsJson } from "./review-run.ts"
import {
  actionOfState,
  AUTHOR_KINDS,
  canRespond,
  createReply,
  replyState,
  replyText,
  requiresText,
  RESPONSE_ACTION_KINDS,
  respondToFinding,
  responseErrorMessage,
  type AuthorKind,
  type FindingState,
  type Reply,
  type ReplyInput,
  type ResponseActionKind,
  type ResponseError
} from "./finding-response.ts"

const TIME = "2026-12-13T01:00:00.000Z"

const ID = "6f9619ff-8b86-4d01-b42d-00c04fc964ff"

const input = (overrides: Partial<ReplyInput>): ReplyInput => ({
  id: ID,
  time: TIME,
  author: RESPONSE_AUTHORS.person,
  action: "comment",
  text: "見た。",
  ...overrides
})

describe("createReply", () => {
  it("4種類の返信を、状態を変えない返信、完了、再オープン、予定なしの理由として作る", () => {
    const made = (["comment", "complete", "reopen", "dismiss"] as const).map((action) => Result.getOrThrow(createReply(input({ action }))))

    expect(made).toStrictEqual([
      { action: "comment", id: ID, time: TIME, author: RESPONSE_AUTHORS.person, text: "見た。" },
      { action: "complete", id: ID, time: TIME, author: RESPONSE_AUTHORS.person, text: "見た。" },
      { action: "reopen", id: ID, time: TIME, author: RESPONSE_AUTHORS.person, text: "見た。" },
      { action: "dismiss", id: ID, time: TIME, author: RESPONSE_AUTHORS.person, reason: "見た。" }
    ])
    expect(made.map((reply) => [replyState(reply), replyText(reply)])).toStrictEqual([
      [undefined, "見た。"],
      ["completed", "見た。"],
      ["open", "見た。"],
      ["not_planned", "見た。"]
    ])
  })

  it("完了と再オープンは文が空でも作り、文は書いたとおりに残す", () => {
    expect([createReply(input({ action: "complete", text: "" })), createReply(input({ action: "reopen", text: " " }))]).toStrictEqual([
      Result.succeed({ action: "complete", id: ID, time: TIME, author: RESPONSE_AUTHORS.person, text: "" }),
      Result.succeed({ action: "reopen", id: ID, time: TIME, author: RESPONSE_AUTHORS.person, text: " " })
    ])
  })

  it("状態を変えない返信と予定なしとしてのクローズは、空白だけの文では作らない", () => {
    expect(
      [
        input({ action: "comment", text: "" }),
        input({ action: "comment", text: " \n\t" }),
        input({ action: "dismiss", text: "" }),
        input({ action: "dismiss", text: "　" })
      ].map((given) => createReply(given))
    ).toStrictEqual([
      Result.fail({ kind: "EmptyText", action: "comment" }),
      Result.fail({ kind: "EmptyText", action: "comment" }),
      Result.fail({ kind: "EmptyText", action: "dismiss" }),
      Result.fail({ kind: "EmptyText", action: "dismiss" })
    ])
  })

  it("エージェントは、理由があっても無くても予定なしとしてクローズできない", () => {
    const agent = RESPONSE_AUTHORS.agent

    expect([
      createReply(input({ author: agent, action: "dismiss" })),
      createReply(input({ author: agent, action: "dismiss", text: "" }))
    ]).toStrictEqual([Result.fail({ kind: "AgentCannotDismiss" }), Result.fail({ kind: "AgentCannotDismiss" })])
  })

  it("書いた人の名前が空白だけなら作らない", () => {
    expect(createReply(input({ author: { name: " ", kind: "person" } }))).toStrictEqual(Result.fail({ kind: "EmptyAuthor" }))
  })

  it("SARIFの日時の形でない時刻では作らない", () => {
    const times = ["2026-12-13 01:00:00", "2026-12-13T10:00:00+09:00", "2026-13-01T00:00:00Z", ""]

    expect(times.map((time) => createReply(input({ time })))).toStrictEqual(times.map((time) => Result.fail({ kind: "InvalidTime", time })))
    expect(Result.isSuccess(createReply(input({ time: "2026-12-13T01:00:00Z" })))).toBe(true)
  })

  it("小文字のUUID v4でないidでは作らず、idの誤りを時刻の誤りより先に返す", () => {
    const ids = ["6F9619FF-8B86-4D01-B42D-00C04FC964FF", "6f9619ff-8b86-1d01-b42d-00c04fc964ff", "6f9619ff-8b86-4d01-c42d-00c04fc964ff", ""]

    expect(ids.map((id) => createReply(input({ id, time: "x" })))).toStrictEqual(ids.map((id) => Result.fail({ kind: "InvalidId", id })))
  })

  it("時刻の誤りを、名前と文の誤りより先に返す", () => {
    expect(createReply(input({ time: "x", author: { name: "", kind: "agent" }, action: "dismiss", text: "" }))).toStrictEqual(
      Result.fail({ kind: "InvalidTime", time: "x" })
    )
  })
})

describe("respondToFinding", () => {
  const TRANSITIONS: Readonly<Record<FindingState, Readonly<Record<AuthorKind, ReadonlyArray<ResponseActionKind>>>>> = {
    open: { person: ["comment", "complete", "dismiss"], agent: ["comment", "complete"] },
    completed: { person: ["comment", "reopen"], agent: ["comment", "reopen"] },
    not_planned: { person: ["comment", "reopen"], agent: ["comment", "reopen"] }
  }

  it("指摘の状態と書く人ごとに、書ける返信は決まっている", () => {
    const allowed = RESPONSE_CASES.filter(({ state, kind, action }) =>
      Result.isSuccess(respondToFinding(state, input({ author: RESPONSE_AUTHORS[kind], action, text: RESPONSE_TEXT })))
    )

    expect(allowed.map(({ state, kind, action }) => [state, kind, action])).toStrictEqual(
      Object.entries(TRANSITIONS).flatMap(([state, byKind]) =>
        Object.entries(byKind).flatMap(([kind, actions]) => actions.map((action) => [state, kind, action]))
      )
    )
  })

  it.each(labeled(ALLOWED_CASES))("%sは、許可の表で許されるので書け、指摘をその返信の状態にする", (_label, { state, kind, action }) => {
    const responded = respondToFinding(state, input({ author: RESPONSE_AUTHORS[kind], action, text: RESPONSE_TEXT }))

    expect(Result.map(responded, (reply) => reply.action)).toStrictEqual(Result.succeed(action))
    expect(canRespond(state, { author: RESPONSE_AUTHORS[kind], action, text: RESPONSE_TEXT })).toBe(true)
  })

  it.each(labeled(REFUSED_CASES))("%sは、許可の表で許されないので理由を返す", (_label, { state, kind, action, expected }) => {
    expect(respondToFinding(state, input({ author: RESPONSE_AUTHORS[kind], action, text: RESPONSE_TEXT }))).toStrictEqual(
      Result.fail(expected)
    )
    expect(canRespond(state, { author: RESPONSE_AUTHORS[kind], action, text: RESPONSE_TEXT })).toBe(false)
  })

  it("1件の返信としての誤りを、状態を移せるかより先に返す", () => {
    expect(respondToFinding("completed", input({ author: RESPONSE_AUTHORS.agent, action: "dismiss" }))).toStrictEqual(
      Result.fail({ kind: "AgentCannotDismiss" })
    )
    expect(respondToFinding("open", input({ action: "reopen", time: "x" }))).toStrictEqual(Result.fail({ kind: "InvalidTime", time: "x" }))
  })

  it("文の要る返信は、文が空なら状態に関わらず書けない", () => {
    expect([
      canRespond("open", { author: RESPONSE_AUTHORS.person, action: "comment", text: " " }),
      canRespond("open", { author: RESPONSE_AUTHORS.person, action: "complete", text: "" })
    ]).toStrictEqual([false, true])
    expect(canRespond("open", { author: { name: "", kind: "person" }, action: "complete", text: "" })).toBe(false)
  })
})

describe("返信の操作と状態", () => {
  it("結果ファイルの状態から、返信の操作を決める", () => {
    const states = [undefined, "completed", "open", "not_planned"] as const

    expect(states.map((state) => actionOfState(state))).toStrictEqual(["comment", "complete", "reopen", "dismiss"])
  })

  it("文が要るのは、状態を変えない返信と予定なしとしてのクローズだけ", () => {
    expect((["comment", "complete", "reopen", "dismiss"] as const).map((action) => requiresText(action))).toStrictEqual([
      true,
      false,
      false,
      true
    ])
  })
})

describe("responseErrorMessage", () => {
  it("エージェントが読んで直せる文にする", () => {
    const errors: ReadonlyArray<ResponseError> = [
      { kind: "InvalidId", id: "x" },
      { kind: "InvalidTime", time: "x" },
      { kind: "EmptyAuthor" },
      { kind: "AgentCannotDismiss" },
      { kind: "EmptyText", action: "comment" },
      { kind: "EmptyText", action: "dismiss" },
      { kind: "InvalidTransition", from: "open", action: "reopen" },
      { kind: "InvalidTransition", from: "completed", action: "dismiss" },
      { kind: "InvalidTransition", from: "not_planned", action: "complete" },
      { kind: "BeforeLastReply", time: "2026-12-13T00:00:00.000Z", last: TIME }
    ]

    expect(errors.map((error) => responseErrorMessage(error))).toStrictEqual([
      "小文字の16進数のUUID v4(8-4-4-4-12の形で、3つ目の区切りが4で始まるもの)ではありません(x)",
      "UTCの日時(2026-12-13T07:35:03.000Zの形)ではありません(x)",
      "書いた人の名前が空です",
      "エージェントの返信では、状態をnot_plannedにできません。予定なしとしてクローズすると決めるのは利用者だけです",
      "状態を変えない返信の文が空です",
      "予定なしとしてクローズする理由が空です",
      "状態がopenの指摘は、completed、not_plannedにだけ変えられます",
      "状態がcompletedの指摘は、openにだけ変えられます",
      "状態がnot_plannedの指摘は、openにだけ変えられます",
      "返信の時刻(2026-12-13T00:00:00.000Z)が、この指摘の最後の返信の時刻(2026-12-13T01:00:00.000Z)より前です。時計が合っているかを確かめてください"
    ])
  })
})

const [SAMPLE_FINDING] = sampleRun.findings

const withReplies = (replies: ReadonlyArray<Reply>): string =>
  renderSarif({ ...sampleRun, findings: SAMPLE_FINDING === undefined ? [] : [{ ...SAMPLE_FINDING, replies }] })

interface RawStep {
  readonly kind: AuthorKind
  readonly action: ResponseActionKind
  readonly text: string
}

const STEP_AUTHORS = { person: { name: "suzuki", kind: "person" }, agent: { name: "GitHub Copilot", kind: "agent" } } as const

const rawStep: fc.Arbitrary<RawStep> = fc.record({
  kind: fc.constantFrom(...AUTHOR_KINDS),
  action: fc.constantFrom(...RESPONSE_ACTION_KINDS),
  text: fc.constantFrom("", " ", "直した。", "仕様どおり。")
})

const stepId = (branch: number, at: number): string => replyIdFrom([branch, at, ...Array.from({ length: 14 }, () => 0)])

const stepAt = (id: string, time: string, step: RawStep): ReadonlyArray<Reply> => {
  const created = createReply({ id, time, author: STEP_AUTHORS[step.kind], action: step.action, text: step.text })

  return Result.isSuccess(created) ? [created.success] : []
}

const repliesOf = (steps: ReadonlyArray<RawStep>, timeAt: (at: number) => string, branch = 0): ReadonlyArray<Reply> =>
  steps.flatMap((step, at) => stepAt(stepId(branch, at), timeAt(at), step))

const hourAt = (at: number): string => `2026-12-12T${String(at).padStart(2, "0")}:00:00.000Z`

const STATE_AFTER = { complete: "completed", reopen: "open", dismiss: "not_planned" } as const

const lastChange = (replies: ReadonlyArray<Reply>): Reply | undefined => replies.findLast((reply) => reply.action !== "comment")

const modelState = (replies: ReadonlyArray<Reply>) => {
  const last = lastChange(replies)

  return last === undefined || last.action === "comment" ? "open" : STATE_AFTER[last.action]
}

type Outcome<B, E> = { readonly success: B } | { readonly failure: E }

const outcomeOf = <A, E, B>(result: Result.Result<A, E>, success: (value: A) => B): Outcome<B, E> =>
  Result.isSuccess(result) ? { success: success(result.success) } : { failure: result.failure }

interface Observation {
  readonly checkpoint: string
  readonly value: unknown
}

const isAt =
  (checkpoint: string) =>
  (entry: Observation): boolean =>
    entry.checkpoint === checkpoint

oracleProperty(
  {
    id: "replies/agent-cannot-dismiss",
    law: {
      statement: "エージェントの予定なしとしてのクローズは、指摘の状態や返信の文に関わらず断られ、新しい結果ファイルの文を返さない",
      authority: "docs/review-run-format.md「返信と状態」、skills/reviewdesk-respond/SKILL.md",
      limits: "返信の履歴は、1件ずつの返信として正しいものだけを並べる。状態の移り方の決まりは履歴に課さない"
    },
    owns: ["src/core/replies.ts#addReply", "src/core/finding-response.ts#respondToFinding"],
    histories: {
      arbitrary: fc.record({ steps: fc.array(rawStep, { maxLength: 5 }), text: fc.constantFrom("", " ", "仕様どおり。") }),
      runs: 200,
      fixedSeeds: [51],
      states: ["open", "completed", "not_planned"],
      constructed: [
        { name: "対応を求める指摘", enters: ["open"], build: (history) => ({ ...history, steps: [], text: "仕様どおり。" }) },
        {
          name: "完了した指摘",
          enters: ["completed"],
          build: (history) => ({ ...history, steps: [{ kind: "agent" as const, action: "complete" as const, text: "直した。" }] })
        },
        {
          name: "予定なしとしてクローズした指摘",
          enters: ["not_planned"],
          build: (history) => ({ ...history, steps: [{ kind: "person" as const, action: "dismiss" as const, text: "仕様どおり。" }] })
        }
      ]
    },
    resolve: ({ steps, text }) => ({ replies: repliesOf(steps, hourAt), text }),
    model: () => ({ failure: { kind: "AgentCannotDismiss" } }),
    driver: ({ replies, text }, observe) => {
      observe("reach", modelState(replies))
      observeOutcome(observe, "replied", () =>
        outcomeOf(
          addReply(withReplies(replies), findingGuid(0), {
            id: ID,
            time: hourAt(20),
            author: STEP_AUTHORS.agent,
            action: "dismiss",
            text
          }),
          (added) => added.text
        )
      )
    },
    check: (_plan, observations, expected) => {
      const replied = observations.find(isAt("replied"))?.value

      return replied === undefined
        ? violation("replied", "返信した結果がありません", "refuse")
        : (differs("replied", "refuse", replied, expected) ?? pass)
    }
  },
  [
    {
      name: "エージェントの予定なしを書いてしまう答え",
      law: "refuse",
      history: { constructed: "対応を求める指摘" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "replied" ? { ...entry, value: { success: sampleSarif } } : entry))
    }
  ]
)

oracleProperty(
  {
    id: "review-run/not-planned-suppression",
    law: {
      statement:
        "指摘が予定なしとしてクローズされている時だけ、SARIFのsuppressionsに1件の抑制を書き、その理由は最後に予定なしとした返信の文になる",
      authority: "SARIF 2.1.0 §3.27.23 suppressions と §3.35 suppression、docs/review-run-format.md「返信と状態」",
      limits: "返信の履歴は、1件ずつの返信として正しいものだけを並べる。状態の移り方の決まりは履歴に課さない"
    },
    owns: ["src/core/review-run.ts#stateOf", "src/core/review-run.ts#notPlannedReason", "src/core/review-run.ts#suppressionsJson"],
    histories: {
      arbitrary: fc.array(rawStep, { maxLength: 6 }),
      runs: 300,
      fixedSeeds: [52],
      states: ["not_planned", "comment-after-dismiss", "reopened-after-dismiss"],
      constructed: [
        {
          name: "予定なしとしてクローズした後の返信",
          enters: ["not_planned", "comment-after-dismiss"],
          build: () => [
            { kind: "person" as const, action: "dismiss" as const, text: "仕様どおり。" },
            { kind: "agent" as const, action: "comment" as const, text: "直した。" }
          ]
        },
        {
          name: "予定なしとしてクローズした後の再オープン",
          enters: ["reopened-after-dismiss"],
          build: () => [
            { kind: "person" as const, action: "dismiss" as const, text: "仕様どおり。" },
            { kind: "agent" as const, action: "reopen" as const, text: "" }
          ]
        }
      ]
    },
    resolve: (steps) => repliesOf(steps, hourAt),
    model: (replies) => {
      const last = lastChange(replies)

      return last?.action === "dismiss" ? [{ kind: "external", status: "accepted", justification: last.reason }] : []
    },
    driver: (replies, observe) => {
      const dismissed = replies.findLastIndex((reply) => reply.action === "dismiss")

      if (modelState(replies) === "not_planned") observe("reach", "not_planned")

      if (dismissed >= 0 && replies.slice(dismissed + 1).some((reply) => reply.action === "comment"))
        observe("reach", "comment-after-dismiss")

      if (dismissed >= 0 && replies.slice(dismissed + 1).some((reply) => reply.action === "reopen"))
        observe("reach", "reopened-after-dismiss")

      const suppressions = suppressionsJson({ replies })
      const justified = suppressions.length === 1 && suppressions[0]?.justification === notPlannedReason({ replies })

      observe("agreement", (stateOf({ replies }) === "not_planned") === justified)
      observe("suppressions", suppressions)
    },
    check: (_plan, observations, expected) => {
      if (observations.find(isAt("agreement"))?.value !== true) {
        return violation("suppressions", "予定なしの状態と、理由の付いた1件の抑制が一致しません", "suppression")
      }

      return differs("suppressions", "suppression", observations.find(isAt("suppressions"))?.value, expected) ?? pass
    }
  },
  [
    {
      name: "予定なしの後の返信で抑制を消す答え",
      law: "suppression",
      history: { constructed: "予定なしとしてクローズした後の返信" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "suppressions" ? { ...entry, value: [] } : entry))
    }
  ]
)

interface OpenCountHistory {
  readonly raw: RawRun
  readonly target: number
  readonly kind: AuthorKind
  readonly action: "complete" | "comment"
}

const RAW_STATE = (state: FindingState | undefined, current: FindingState): FindingState => state ?? current

const rawStateOf = (finding: RawRun["findings"][number]): FindingState =>
  (finding.replies ?? []).reduce<FindingState>((current, reply) => RAW_STATE(reply.state, current), "open")

const OPEN_FINDING = {
  criterion: 0,
  file: 0,
  level: "warning" as const,
  message: "変数名が役割を表していない。",
  startLine: 1,
  lines: 0,
  startColumn: undefined,
  width: undefined
}

oracleProperty(
  {
    id: "replies/open-count",
    law: {
      statement:
        "対応を求める指摘を完了にすると、対応を求める指摘の数が1つ減り、状態を変えない返信では数が変わらない。完了にできない指摘は断る",
      authority: "docs/review-run-format.md「返信と状態」",
      limits: "読める実行の、1件の指摘への1件の返信を確かめる"
    },
    owns: ["src/core/replies.ts#addReply", "src/core/replies.ts#openCount"],
    histories: {
      arbitrary: fc.record({
        raw: rawRun.filter((raw) => raw.findings.length > 0),
        target: fc.nat(5),
        kind: fc.constantFrom(...AUTHOR_KINDS),
        action: fc.constantFrom("complete" as const, "comment" as const)
      }),
      runs: 200,
      fixedSeeds: [53],
      states: ["completes-open", "completes-closed", "comments"],
      constructed: [
        {
          name: "対応を求める指摘を完了にする",
          enters: ["completes-open"],
          build: (history): OpenCountHistory => ({
            ...history,
            raw: { ...history.raw, findings: [OPEN_FINDING] },
            target: 0,
            action: "complete"
          })
        },
        {
          name: "完了した指摘をもう一度完了にする",
          enters: ["completes-closed"],
          build: (history): OpenCountHistory => ({
            ...history,
            raw: { ...history.raw, findings: [{ ...OPEN_FINDING, replies: [{ agent: true, text: "直した。", state: "completed" }] }] },
            target: 0,
            action: "complete"
          })
        },
        {
          name: "対応を求める指摘に返信する",
          enters: ["comments"],
          build: (history): OpenCountHistory => ({
            ...history,
            raw: { ...history.raw, findings: [OPEN_FINDING] },
            target: 0,
            action: "comment"
          })
        }
      ]
    },
    resolve: (history: OpenCountHistory) => ({
      ...history,
      raw: { ...history.raw, kind: "paths" as const },
      target: history.target % history.raw.findings.length
    }),
    model: ({ raw, target, action }) => {
      const requiring = raw.findings.filter((finding) => finding.level !== "note" && rawStateOf(finding) === "open").length
      const finding = raw.findings[target] ?? OPEN_FINDING
      const state = rawStateOf(finding)

      if (action === "comment") return { success: requiring }

      if (state !== "open") return { failure: { kind: "InvalidTransition", from: state, action } }

      return { success: requiring - (finding.level === "note" ? 0 : 1) }
    },
    driver: ({ raw, target, kind, action }, observe) => {
      const finding = raw.findings[target] ?? OPEN_FINDING

      if (action === "comment") observe("reach", "comments")
      else observe("reach", rawStateOf(finding) === "open" ? "completes-open" : "completes-closed")
      observeOutcome(observe, "replied", () =>
        outcomeOf(
          Result.flatMap(
            addReply(renderSarif(toRun(raw)), findingGuid(target), {
              id: ID,
              time: hourAt(20),
              author: STEP_AUTHORS[kind],
              action,
              text: "直した。"
            }),
            (added) => parseRunLog(added.text)
          ),
          (written) => openCount(written.run)
        )
      )
    },
    check: (_plan, observations, expected) => {
      const replied = observations.find(isAt("replied"))?.value

      return replied === undefined
        ? violation("replied", "返信した結果がありません", "count")
        : (differs("replied", "count", replied, expected) ?? pass)
    }
  },
  [
    {
      name: "完了にしても数を減らさない答え",
      law: "count",
      history: { constructed: "対応を求める指摘を完了にする" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "replied" ? { ...entry, value: { success: 1 } } : entry))
    }
  ]
)

interface MergeHistory {
  readonly common: ReadonlyArray<RawStep>
  readonly ours: ReadonlyArray<RawStep>
  readonly theirs: ReadonlyArray<RawStep>
  readonly others: ReadonlyArray<RawStep>
}

const minuteAt = (minute: number): string => `2026-12-12T05:${String(minute).padStart(2, "0")}:00.000Z`

const branches = ({ common, ours, theirs, others }: MergeHistory) => {
  const shared = repliesOf(common, hourAt)

  return {
    ours: [...shared, ...repliesOf(ours, minuteAt, 1)],
    theirs: [...shared, ...repliesOf(theirs, minuteAt, 2)],
    others: [...shared, ...repliesOf(others, minuteAt, 3)]
  }
}

const BY_TIME_AND_ID = (left: Reply, right: Reply): number =>
  Date.parse(left.time) - Date.parse(right.time) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)

interface Merged {
  readonly replies: ReadonlyArray<unknown>
  readonly state: FindingState
}

const writtenOf = (text: string): Merged => {
  const run = Result.getOrThrow(parseRunLog(text)).run
  const finding = run.findings[0]

  return { replies: (finding?.replies ?? []).map((reply) => replyJson(reply)), state: finding === undefined ? "open" : stateOf(finding) }
}

const mergedText = (local: string, incoming: string): string => Result.getOrThrow(mergeReplies(local, incoming)).text

oracleProperty(
  {
    id: "replies/merge",
    law: {
      statement:
        "同じ実行の結果ファイルの返信を取り込むと、取り込む順と組み方と繰り返しによらず、idで重ねない全ての返信が時刻とidの順に並び、状態も同じになる",
      authority: "docs/review-run-format.md「返信の合併」、docs/design.md「ビューア」の結果ファイルの取り込み",
      limits:
        "同じidの返信は同じ中身にする。中身の違う同じidの競合は、別のテストで確かめる。状態の移り方の決まりは、取り込んだ履歴に課さない"
    },
    owns: ["src/core/replies.ts#mergeReplies", "src/core/replies.ts#mergeReplyLists"],
    histories: {
      arbitrary: fc.record({
        common: fc.array(rawStep, { maxLength: 3 }),
        ours: fc.array(rawStep, { maxLength: 3 }),
        theirs: fc.array(rawStep, { maxLength: 3 }),
        others: fc.array(rawStep, { maxLength: 3 })
      }),
      runs: 150,
      fixedSeeds: [54],
      states: ["both-added", "nothing-added"],
      constructed: [
        {
          name: "両方で同じ時刻に返信を足した",
          enters: ["both-added"],
          build: (): MergeHistory => ({
            common: [{ kind: "agent", action: "complete", text: "直した。" }],
            ours: [{ kind: "person", action: "reopen", text: "" }],
            theirs: [{ kind: "person", action: "comment", text: "仕様どおり。" }],
            others: [{ kind: "person", action: "comment", text: "直した。" }]
          })
        },
        {
          name: "どちらも足していない",
          enters: ["nothing-added"],
          build: (): MergeHistory => ({ common: [], ours: [], theirs: [], others: [] })
        }
      ]
    },
    resolve: branches,
    model: ({ ours, theirs, others }): Merged => {
      const byId = new Map([...ours, ...theirs, ...others].map((reply) => [reply.id, reply]))
      const sorted = [...byId.values()].toSorted(BY_TIME_AND_ID)

      return { replies: sorted.map((reply) => replyJson(reply)), state: modelState(sorted) }
    },
    driver: ({ ours, theirs, others }, observe) => {
      const shared = ours.filter((reply) => theirs.includes(reply)).length
      const [a, b, c] = [withReplies(ours), withReplies(theirs), withReplies(others)]

      if (ours.length > shared && theirs.length > shared) observe("reach", "both-added")

      if (ours.length === shared && theirs.length === shared) observe("reach", "nothing-added")

      observeOutcome(observe, "(a+b)+c", () => writtenOf(mergedText(mergedText(a, b), c)))
      observeOutcome(observe, "a+(b+c)", () => writtenOf(mergedText(a, mergedText(b, c))))
      observeOutcome(observe, "(c+b)+a", () => writtenOf(mergedText(mergedText(c, b), a)))
      observeOutcome(observe, "x+x", () => writtenOf(mergedText(mergedText(mergedText(a, b), c), mergedText(mergedText(a, b), c))))
    },
    check: (_plan, observations, expected) =>
      differs("(a+b)+c", "merge", observations.find(isAt("(a+b)+c"))?.value, expected) ??
      differs("a+(b+c)", "associative", observations.find(isAt("a+(b+c)"))?.value, expected) ??
      differs("(c+b)+a", "commutative", observations.find(isAt("(c+b)+a"))?.value, expected) ??
      differs("x+x", "idempotent", observations.find(isAt("x+x"))?.value, expected) ??
      pass
  },
  [
    {
      name: "取り込む順で返信が変わる答え",
      law: "commutative",
      history: { constructed: "両方で同じ時刻に返信を足した" },
      corrupt: (trace, { ours }) =>
        trace.map((entry) =>
          entry.checkpoint === "(c+b)+a"
            ? { ...entry, value: { replies: ours.map((reply) => replyJson(reply)), state: modelState(ours) } }
            : entry
        )
    },
    {
      name: "組み方で返信を失う答え",
      law: "associative",
      history: { constructed: "両方で同じ時刻に返信を足した" },
      corrupt: (trace, { theirs }) =>
        trace.map((entry) =>
          entry.checkpoint === "a+(b+c)"
            ? { ...entry, value: { replies: theirs.map((reply) => replyJson(reply)), state: modelState(theirs) } }
            : entry
        )
    },
    {
      name: "同じファイルの取り込みで返信を重ねる答え",
      law: "idempotent",
      history: { constructed: "両方で同じ時刻に返信を足した" },
      corrupt: (trace, { ours }) =>
        trace.map((entry) =>
          entry.checkpoint === "x+x"
            ? { ...entry, value: { replies: [...ours, ...ours].map((reply) => replyJson(reply)), state: "open" } }
            : entry
        )
    }
  ]
)
