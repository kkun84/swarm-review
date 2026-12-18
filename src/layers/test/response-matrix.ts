import {
  ACTION_STATES,
  ALLOWED_ACTOR_ACTIONS,
  ALLOWED_RESPONSE_ACTIONS,
  AUTHOR_KINDS,
  FINDING_STATES,
  RESPONSE_ACTION_KINDS,
  type AuthorKind,
  type FindingState,
  type Reply,
  type ResponseActionKind,
  type ResponseError
} from "../../core/finding-response.ts"
import { renderSarif } from "../../core/review-run.ts"
import { replyFrom, replyIdOf, sampleRun } from "./runs.ts"

export interface ResponseCase {
  readonly state: FindingState
  readonly kind: AuthorKind
  readonly action: ResponseActionKind
}

interface RefusedCase extends ResponseCase {
  readonly expected: ResponseError
}

const isAmong = (actions: ReadonlyArray<ResponseActionKind>, action: ResponseActionKind): boolean => actions.includes(action)

const expectedOf = ({ state, kind, action }: ResponseCase): ResponseError | undefined => {
  if (!isAmong(ALLOWED_ACTOR_ACTIONS[kind], action)) return { kind: "AgentCannotDismiss" }

  return isAmong(ALLOWED_RESPONSE_ACTIONS[state], action) ? undefined : { kind: "InvalidTransition", from: state, action }
}

export const RESPONSE_CASES: ReadonlyArray<ResponseCase> = FINDING_STATES.flatMap((state) =>
  AUTHOR_KINDS.flatMap((kind) => RESPONSE_ACTION_KINDS.map((action) => ({ state, kind, action })))
)

export const ALLOWED_CASES: ReadonlyArray<ResponseCase> = RESPONSE_CASES.filter((responseCase) => expectedOf(responseCase) === undefined)

export const REFUSED_CASES: ReadonlyArray<RefusedCase> = RESPONSE_CASES.flatMap(({ state, kind, action }) => {
  const expected = expectedOf({ state, kind, action })

  return expected === undefined ? [] : [{ state, kind, action, expected }]
})

export const RESPONSE_AUTHORS = {
  person: { name: "suzuki", kind: "person" },
  agent: { name: "GitHub Copilot", kind: "agent" }
} as const

export const RESPONSE_TEXT = "対応を書いた。"

const HISTORY: Readonly<Record<FindingState, ReadonlyArray<Reply>>> = {
  open: [],
  completed: [
    replyFrom({
      id: replyIdOf(0, 0),
      time: "2026-12-12T00:00:00.000Z",
      author: RESPONSE_AUTHORS.agent,
      action: "complete",
      text: "直した。"
    })
  ],
  not_planned: [
    replyFrom({
      id: replyIdOf(0, 0),
      time: "2026-12-12T00:00:00.000Z",
      author: RESPONSE_AUTHORS.person,
      action: "dismiss",
      text: "仕様どおり。"
    })
  ]
}

const [SAMPLE_FINDING] = sampleRun.findings

export const sarifInState = (state: FindingState): string =>
  renderSarif({ ...sampleRun, findings: SAMPLE_FINDING === undefined ? [] : [{ ...SAMPLE_FINDING, replies: HISTORY[state] }] })

export const stateAfter = ({ state, action }: ResponseCase): FindingState => ACTION_STATES[action] ?? state

const caseLabel = ({ state, kind, action }: ResponseCase): string => `${state}の指摘への${kind}の${action}`

export const labeled = <C extends ResponseCase>(cases: ReadonlyArray<C>): ReadonlyArray<readonly [string, C]> =>
  cases.map((responseCase) => [caseLabel(responseCase), responseCase])
