import { Result } from "effect"
import { createAnchor, type Anchor, type LineAnchor } from "./anchor.ts"
import { fixAnchorWith, type Fix } from "./fix.ts"
import { array, fail, isObject, object, parseJson, string, type JsonObject, type Read } from "./json-reader.ts"
import {
  appendReply,
  respondToFinding,
  responseErrorMessage,
  sortReplies,
  type FindingState,
  type Reply,
  type ReplyInput,
  type ResponseError
} from "./finding-response.ts"
import { isManagedSuppression, rawReplies, readRun } from "./parse-run.ts"
import { joinPath, normalizePath } from "./paths.ts"
import { artifactContents } from "./run-view.ts"
import { UUID_BYTES, uuidFromBytes } from "./uuid.ts"
import {
  lineSpan,
  notPlannedReason,
  replyJson,
  requiresAction,
  stateOf,
  suppressionsJson,
  type Artifact,
  type Finding,
  type Level,
  type ReviewRun
} from "./review-run.ts"

const RUN = "runs[0]"

export interface ParsedLog {
  readonly log: JsonObject
  readonly run: ReviewRun
}

export const parseRunLog = (text: string): Read<ParsedLog> =>
  Result.gen(function* () {
    const log = yield* object(yield* parseJson(text, "結果ファイル"), "結果ファイル")
    const run = yield* readRun(log)

    return { log, run }
  })

const parsedLog = (text: string, name: string): Read<ParsedLog> => Result.mapError(parseRunLog(text), (reason) => `${name}: ${reason}`)

type RawReplies = ReadonlyMap<string, JsonObject>

const rawRepliesOf = (result: JsonObject): RawReplies =>
  new Map(
    Result.getOrElse(array(rawReplies(result), "replies"), () => []).flatMap((item): ReadonlyArray<readonly [string, JsonObject]> =>
      Result.match(
        Result.flatMap(object(item, "reply"), (reply) => Result.map(string(reply["id"], "id"), (id) => [id, reply] as const)),
        {
          onFailure: () => [],
          onSuccess: (entry) => [entry]
        }
      )
    )
  )

const suppressionsOf = (result: JsonObject, replies: ReadonlyArray<Reply>): { readonly suppressions?: ReadonlyArray<unknown> } => {
  const existing = Result.getOrElse(array(result["suppressions"], "suppressions"), () => [])
  const suppressions = [...existing.filter((item) => !isManagedSuppression(item)), ...suppressionsJson({ replies })]

  return result["suppressions"] === undefined && suppressions.length === 0 ? {} : { suppressions }
}

const withReplies = (result: JsonObject, replies: ReadonlyArray<Reply>, raw: RawReplies): JsonObject => {
  const { suppressions: _, ...rest } = result
  const updated = { ...rest, ...suppressionsOf(result, replies) }

  if (replies.length === 0) return updated

  const properties = isObject(result["properties"]) ? result["properties"] : {}
  const reviewRun = isObject(properties["reviewRun"]) ? properties["reviewRun"] : {}
  const written = sortReplies(replies).map((reply) => raw.get(reply.id) ?? replyJson(reply))

  return { ...updated, properties: { ...properties, reviewRun: { ...reviewRun, replies: written } } }
}

export interface Rewritten {
  readonly text: string
  readonly run: ReviewRun
}

interface Updates {
  readonly repliesAt: (at: number) => ReadonlyArray<Reply>
  readonly rawAt: (at: number, result: JsonObject) => RawReplies
}

const rewrite = (log: JsonObject, base: ReviewRun, updates: Updates): Read<Rewritten> =>
  Result.gen(function* () {
    const runs = yield* array(log["runs"], "runs")
    const run = yield* object(runs[0], RUN)
    const results = yield* array(run["results"], `${RUN}.results`)
    const findings = base.findings.map((finding, at) => ({ ...finding, replies: sortReplies(updates.repliesAt(at)) }))

    const rewritten = yield* Result.all(
      results.map((value, at) =>
        Result.map(object(value, `${RUN}.results[${at}]`), (result) =>
          withReplies(result, findings[at]?.replies ?? [], updates.rawAt(at, result))
        )
      )
    )

    const output = `${JSON.stringify({ ...log, runs: [{ ...run, results: rewritten }] }, undefined, 2)}\n`

    return { text: output, run: { ...base, findings } }
  })

export type ReplyFailure = { readonly kind: "InvalidResult"; readonly reason: string } | ResponseError

const invalidResult = <A>(read: Read<A>): Result.Result<A, ReplyFailure> =>
  Result.mapError(read, (reason) => ({ kind: "InvalidResult", reason }))

export const replyFailureMessage = (failure: ReplyFailure): string =>
  failure.kind === "InvalidResult" ? failure.reason : responseErrorMessage(failure)

interface Added extends Rewritten {
  readonly reply: Reply
}

export const addParsedReply = ({ log, run }: ParsedLog, guid: string, input: ReplyInput): Result.Result<Added, ReplyFailure> =>
  Result.gen(function* () {
    const target = run.findings.findIndex((finding) => finding.guid === guid)
    const finding = run.findings[target]

    if (finding === undefined) return yield* invalidResult(fail("guid", `結果ファイルにこの指摘がありません(${guid})`))

    if (finding.replies.some((reply) => reply.id === input.id)) {
      return yield* invalidResult(fail("id", `この指摘には同じidの返信があります(${input.id})`))
    }

    const reply = yield* respondToFinding(stateOf(finding), input)
    const replies = yield* appendReply(finding.replies, reply)

    const rewritten = yield* invalidResult(
      rewrite(log, run, {
        repliesAt: (at) => (at === target ? replies : (run.findings[at]?.replies ?? [])),
        rawAt: (_, result) => rawRepliesOf(result)
      })
    )

    return { ...rewritten, reply }
  })

export const addReply = (text: string, guid: string, input: ReplyInput): Result.Result<Added, ReplyFailure> =>
  Result.flatMap(invalidResult(parseRunLog(text)), (parsed) => addParsedReply(parsed, guid, input))

export const REPLY_ID_BYTES = UUID_BYTES

export const replyIdFrom = (bytes: ReadonlyArray<number>): string => uuidFromBytes(bytes)

const replyKey = (reply: Reply): string => JSON.stringify(replyJson(reply))

interface ReplyConflict {
  readonly id: string
}

const mergeReplyLists = (left: ReadonlyArray<Reply>, right: ReadonlyArray<Reply>): Result.Result<ReadonlyArray<Reply>, ReplyConflict> => {
  const byId = new Map(left.map((reply) => [reply.id, reply]))

  for (const reply of right) {
    const known = byId.get(reply.id)

    if (known === undefined) byId.set(reply.id, reply)
    else if (replyKey(known) !== replyKey(reply)) return Result.fail({ id: reply.id })
  }

  return Result.succeed(sortReplies([...byId.values()]))
}

const fixedData = (run: ReviewRun): string =>
  JSON.stringify({ ...run, findings: run.findings.map((finding) => Object.assign({}, finding, { replies: [] })) })

const sameRun = (local: ReviewRun, incoming: ReviewRun): Read<void> => {
  if (local.guid !== incoming.guid) {
    return fail(`${RUN}.automationDetails.guid`, "別の実行の結果ファイルです")
  }

  return fixedData(local) === fixedData(incoming)
    ? Result.void
    : fail("取り込む結果ファイル", "返信と状態のほかに、指摘、位置、文、スナップショットのどれかが手元の結果ファイルと違います")
}

const mergedFindings = (local: ReviewRun, incoming: ReviewRun): Read<ReadonlyArray<ReadonlyArray<Reply>>> =>
  Result.all(
    local.findings.map((finding, at) =>
      Result.mapError(
        mergeReplyLists(finding.replies, incoming.findings[at]?.replies ?? []),
        ({ id }) => `${RUN}.results[${at}].properties.reviewRun.replies: 同じidで中身の違う返信があります(${id})`
      )
    )
  )

const resultsOf = (log: JsonObject): ReadonlyArray<JsonObject> => {
  const runs = Array.isArray(log["runs"]) ? log["runs"] : []
  const run: unknown = runs[0]
  const results = isObject(run) && Array.isArray(run["results"]) ? run["results"] : []

  return results.filter((result) => isObject(result))
}

export const mergeParsedReplies = (base: ParsedLog, incoming: string): Read<Rewritten> =>
  Result.gen(function* () {
    const other = yield* parsedLog(incoming, "取り込む結果ファイル")
    yield* sameRun(base.run, other.run)
    const merged = yield* mergedFindings(base.run, other.run)
    const incomingResults = resultsOf(other.log)

    return yield* rewrite(base.log, base.run, {
      repliesAt: (at) => merged[at] ?? [],
      rawAt: (at, result) => {
        const theirs = incomingResults[at]

        return new Map([...(theirs === undefined ? [] : rawRepliesOf(theirs)), ...rawRepliesOf(result)])
      }
    })
  })

export const mergeReplies = (local: string, incoming: string): Read<Rewritten> =>
  Result.flatMap(parsedLog(local, "手元の結果ファイル"), (base) => mergeParsedReplies(base, incoming))

export const openCount = (run: ReviewRun): number => run.findings.filter((finding) => requiresAction(finding)).length

export interface FindingView {
  readonly guid: string
  readonly file: string
  readonly workspaceFile?: string
  readonly startLine: number
  readonly endLine: number
  readonly criterion: string
  readonly level: Level
  readonly message: string
  readonly state: FindingState
  readonly reason?: string
  readonly requiresAction: boolean
  readonly fix?: Fix
  readonly replies: ReadonlyArray<Reply>
  readonly anchor?: Anchor
}

export const workspaceFileOf = (run: ReviewRun, path: string): string | undefined => {
  if (run.kind === "paths") return path

  const tree = run.diff.after.workingTree

  return tree === undefined ? undefined : normalizePath(joinPath(tree, path))
}

const fileOf = (run: ReviewRun, artifact: Artifact | undefined) => {
  const path = artifact?.path ?? ""
  const workspaceFile = workspaceFileOf(run, path)

  return { file: path, ...(workspaceFile === undefined ? {} : { workspaceFile }) }
}

const anchorOf = (
  run: ReviewRun,
  finding: Finding,
  workspaceFile: string | undefined,
  currents: CurrentFiles,
  matchers: Map<number, LineAnchor>
) => {
  if (workspaceFile === undefined || !currents.has(workspaceFile)) return {}

  const existing = matchers.get(finding.artifactIndex)
  const matcher = existing ?? createAnchor(artifactContents(run, finding.artifactIndex), currents.get(workspaceFile))

  if (existing === undefined) matchers.set(finding.artifactIndex, matcher)

  return {
    anchor: fixAnchorWith(matcher, lineSpan(finding.region), finding.fix)
  }
}

export type CurrentFiles = ReadonlyMap<string, string | undefined>

export const findingViews = (run: ReviewRun, currents: CurrentFiles = new Map()): ReadonlyArray<FindingView> => {
  const matchers = new Map<number, LineAnchor>()

  return run.findings.map((finding) => {
    const reason = notPlannedReason(finding)
    const file = fileOf(run, run.artifacts[finding.artifactIndex])

    return {
      guid: finding.guid,
      ...file,
      ...lineSpan(finding.region),
      criterion: finding.ruleId,
      level: finding.level,
      message: finding.message,
      state: stateOf(finding),
      ...(reason === undefined ? {} : { reason }),
      requiresAction: requiresAction(finding),
      ...(finding.fix === undefined ? {} : { fix: finding.fix }),
      replies: finding.replies,
      ...anchorOf(run, finding, file.workspaceFile, currents, matchers)
    }
  })
}
