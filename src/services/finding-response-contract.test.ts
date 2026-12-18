import { assert, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { ACTION_STATES, responseErrorMessage, type FindingState } from "../core/finding-response.ts"
import { stateOf } from "../core/review-run.ts"
import { TestFiles, testLayer } from "../layers/test/index.ts"
import { ALLOWED_CASES, labeled, REFUSED_CASES, RESPONSE_AUTHORS, RESPONSE_TEXT, sarifInState } from "../layers/test/response-matrix.ts"
import { findingGuid } from "../layers/test/runs.ts"
import { ReplyRejected } from "./errors.ts"
import { loadRun, replyToFinding } from "./result-file.ts"

const RESULT = ".review-history/20261213-073503-e688.reviewdesk.sarif"

const resultText = Effect.gen(function* () {
  const files = yield* (yield* TestFiles).read

  return new TextDecoder().decode(files.get(RESULT))
})

const writtenState = Effect.gen(function* () {
  const [finding] = (yield* loadRun(RESULT)).findings
  assert(finding !== undefined)

  return stateOf(finding)
})

const inState = (state: FindingState) => Effect.provide(testLayer({ files: { [RESULT]: sarifInState(state) } }))

describe("replyToFindingと指摘への対応の許可の表", () => {
  it.effect.each(labeled(ALLOWED_CASES))("%sは、許されるので書き、指摘をその返信の状態にする", ([, { state, kind, action }]) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-13T00:00:00.000Z"))
      yield* replyToFinding({ resultFile: RESULT, guid: findingGuid(0), author: RESPONSE_AUTHORS[kind], action, text: RESPONSE_TEXT })

      expect(yield* writtenState).toBe(ACTION_STATES[action] ?? state)
    }).pipe(inState(state))
  )

  it.effect.each(labeled(REFUSED_CASES))(
    "%sは、許されないので理由を返し、結果ファイルを変えない",
    ([, { state, kind, action, expected }]) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          replyToFinding({ resultFile: RESULT, guid: findingGuid(0), author: RESPONSE_AUTHORS[kind], action, text: RESPONSE_TEXT })
        )

        expect(error).toStrictEqual(new ReplyRejected({ file: RESULT, detail: responseErrorMessage(expected) }))
        expect(yield* resultText).toBe(sarifInState(state))
      }).pipe(inState(state))
  )
})
