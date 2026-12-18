import { assert, describe, expect, it } from "vitest"
import { stateOf } from "../../../core/review-run.ts"
import {
  ALLOWED_CASES,
  labeled,
  REFUSED_CASES,
  RESPONSE_AUTHORS,
  RESPONSE_TEXT,
  sarifInState,
  stateAfter,
  type ResponseCase
} from "../../test/response-matrix.ts"
import { findingGuid } from "../../test/runs.ts"
import { parseOnce } from "./parse-once.ts"
import { canRespondTo, isLoaded, load, respond, type Loaded } from "./viewer-model.ts"

const guid = findingGuid(0)
const time = "2026-12-13T01:00:00.000Z"

const REPLY_ID = "00000400-0000-4000-8000-000000000000"

const personCases = <C extends ResponseCase>(cases: ReadonlyArray<C>): ReadonlyArray<C> =>
  cases.filter((responseCase) => responseCase.kind === "person")

const drafted = ({ state }: ResponseCase): Loaded => {
  const loaded = load(sarifInState(state))
  assert(isLoaded(loaded))

  return { ...loaded, author: RESPONSE_AUTHORS.person.name, drafts: { [guid]: RESPONSE_TEXT } }
}

const stateIn = (loaded: Loaded) => {
  const parsed = parseOnce(loaded.text)
  assert(parsed.ok)
  const [finding] = parsed.run.findings
  assert(finding !== undefined)

  return stateOf(finding)
}

describe("Viewerのモデルと指摘への対応の許可の表", () => {
  it.each(labeled(personCases(ALLOWED_CASES)))("%sは、許されるので書き、指摘をその返信の状態にする", (_label, responseCase) => {
    const before = drafted(responseCase)

    expect(canRespondTo(before, guid, responseCase.action)).toBe(true)
    expect(stateIn(respond(before, guid, responseCase.action, { id: REPLY_ID, time }))).toBe(stateAfter(responseCase))
  })

  it.each(labeled(personCases(REFUSED_CASES)))("%sは、許されないので何も変えない", (_label, responseCase) => {
    const before = drafted(responseCase)

    expect(canRespondTo(before, guid, responseCase.action)).toBe(false)
    expect(respond(before, guid, responseCase.action, { id: REPLY_ID, time })).toBe(before)
  })
})
