import { Result } from "effect"
import {
  array,
  arrayOf,
  boolean,
  fail,
  index,
  isObject,
  nonEmptyString,
  object,
  oneOf,
  optional,
  parseJson,
  positiveInteger,
  string,
  utcDateTime,
  type JsonObject,
  type Read
} from "./json-reader.ts"
import { readRevision as readRevisionFields } from "./diff-spec.ts"
import {
  actionOfState,
  AUTHOR_KINDS,
  createReply,
  FINDING_STATES,
  responseErrorMessage,
  sortReplies,
  type Reply,
  type ReplyValidationError
} from "./finding-response.ts"
import { linesOfReplacement, offsetsOf, type Fix } from "./fix.ts"
import { fencedText } from "./markdown.ts"
import { isSafeRelativePath, isWorkspacePath } from "./paths.ts"
import {
  baseIdOf,
  CRITERIA_BASE,
  diffPair,
  FORMAT_VERSION,
  lineSpan,
  MANAGED_SUPPRESSION,
  notPlannedReason,
  reviewRun,
  runProblemMessage,
  SOURCE_ROOT,
  sortChanges,
  STATE_BASES,
  type Artifact,
  type Criteria,
  type CriterionDocument,
  type DiffChange,
  type DiffInfo,
  type DiffPair,
  type DiffSide,
  type DiffState,
  type Finding,
  type Region,
  type ReviewRun,
  type Revision,
  type Rule,
  type RunProblem,
  type Target
} from "./review-run.ts"
import { GUID_EXPECTED, isGuid, isUuidV4, UUID_V4_EXPECTED } from "./uuid.ts"

type ParseResult = { readonly ok: true; readonly run: ReviewRun } | { readonly ok: false; readonly reason: string }

const RUN = "runs[0]"
const DRIVER = `${RUN}.tool.driver`
const INVOCATION = `${RUN}.invocations[0]`
const NOTIFICATIONS = `${INVOCATION}.toolExecutionNotifications`
const CHANGE_ROLES = ["added", "modified", "renamed"] as const

type ChangeRole = (typeof CHANGE_ROLES)[number]

const decodeSegment = (segment: string): string | undefined =>
  Result.getOrUndefined(Result.try({ try: () => decodeURIComponent(segment), catch: (error) => error }))

const uriToPath = (uri: string, path: string): Read<string> => {
  if (uri === "./") return Result.succeed("")

  if (!uri.includes("%")) return Result.succeed(uri)

  const segments = uri.split("/").map((segment) => decodeSegment(segment))

  return segments.every((segment) => segment !== undefined)
    ? Result.succeed(segments.join("/"))
    : fail(path, `パーセントエンコードを戻せません(${uri})`)
}

export const readRegion = (value: unknown, path: string): Read<Region> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const startLine = yield* positiveInteger(json["startLine"], `${path}.startLine`)
    const startColumn = yield* optional(json["startColumn"], (v) => positiveInteger(v, `${path}.startColumn`))
    const endLine = yield* optional(json["endLine"], (v) => positiveInteger(v, `${path}.endLine`))
    const endColumn = yield* optional(json["endColumn"], (v) => positiveInteger(v, `${path}.endColumn`))
    const lastLine = endLine ?? startLine

    if (lastLine < startLine) {
      return yield* fail(path, "終了行が開始行より前です")
    }

    if (lastLine === startLine && startColumn !== undefined && endColumn !== undefined && endColumn < startColumn) {
      return yield* fail(path, "終了列が開始列より前です")
    }

    return {
      startLine,
      ...(startColumn === undefined ? {} : { startColumn }),
      ...(endLine === undefined ? {} : { endLine }),
      ...(endColumn === undefined ? {} : { endColumn })
    }
  })

const OUTSIDE_SNAPSHOT =
  "スナップショットの範囲の外です。行と列は、スナップショットの行数と各行のUTF-16のコード単位の数の中に収めてください"

const readRegionIn = (value: unknown, path: string, contents: string): Read<Region> =>
  Result.flatMap(readRegion(value, path), (region) =>
    offsetsOf(contents, region) === undefined ? fail(path, OUTSIDE_SNAPSHOT) : Result.succeed(region)
  )

const PLACEHOLDER = /\{\{|\}\}|\{(\d+)\}/gu

const readMessage = (value: unknown, path: string, format: "text" | "markdown" = "text"): Read<string> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const text = yield* string(json[format], `${path}.${format}`)
    const values = (yield* optional(json["arguments"], (v) => arrayOf(v, `${path}.arguments`, string))) ?? []

    if (!text.includes("{") && !text.includes("}")) return text

    const missing = [...text.matchAll(PLACEHOLDER)].find(([, at]) => at !== undefined && Number(at) >= values.length)

    if (missing !== undefined) {
      return yield* fail(`${path}.arguments`, `${missing[0]}に当てる要素がありません`)
    }

    return text.replaceAll(PLACEHOLDER, (match, at: string | undefined) =>
      at === undefined ? match.slice(1) : (values[Number(at)] ?? match)
    )
  })

const readBody = (help: JsonObject, path: string): Read<string> =>
  Result.flatMap(readMessage(help, path, "markdown"), (markdown) => {
    const body = fencedText(markdown, "markdown")

    return body === undefined
      ? fail(`${path}.markdown`, "観点ファイルの本文を、言語名markdownのコードブロックに入れていません")
      : Result.succeed(body)
  })

interface ReadRule {
  readonly rule: Rule
  readonly body: string | undefined
}

const readCriterionBody = (json: JsonObject, path: string, criteria: boolean): Read<string | undefined> =>
  Result.gen(function* () {
    const help = yield* optional(json["help"], (v) => object(v, `${path}.help`))

    return criteria && help !== undefined && help["markdown"] !== undefined ? yield* readBody(help, `${path}.help`) : undefined
  })

const readRule = (value: unknown, path: string, criteria: boolean): Read<ReadRule> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const shortDescription = yield* optional(json["shortDescription"], (v) => readMessage(v, `${path}.shortDescription`))
    const fullDescription = yield* optional(json["fullDescription"], (v) => readMessage(v, `${path}.fullDescription`))
    const helpUri = yield* optional(json["helpUri"], (v) => string(v, `${path}.helpUri`))

    return {
      rule: {
        id: yield* string(json["id"], `${path}.id`),
        ...(shortDescription === undefined ? {} : { shortDescription }),
        ...(fullDescription === undefined ? {} : { fullDescription }),
        ...(helpUri === undefined ? {} : { helpUri })
      },
      body: yield* readCriterionBody(json, path, criteria)
    }
  })

const readNotification = (value: unknown, path: string, rules: ReadonlyArray<Rule>): Read<string> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const rulePath = `${path}.associatedRule`
    const rule = yield* object(json["associatedRule"], rulePath)
    const id = yield* nonEmptyString(rule["id"], `${rulePath}.id`)
    const at = yield* optional(rule["index"], (v) => index(v, `${rulePath}.index`))

    if (at !== undefined && rules[at]?.id !== id) {
      return yield* fail(`${rulePath}.index`, `tool.driver.rulesの${id}を指していません`)
    }

    return id
  })

const readUnfinished = (invocation: JsonObject, rules: ReadonlyArray<Rule>, criteria: boolean): Read<ReadonlyArray<string>> =>
  Result.flatMap(
    optional(invocation["toolExecutionNotifications"], (v) =>
      arrayOf(v, NOTIFICATIONS, (item, path) => readNotification(item, path, rules))
    ),
    (unfinished = []) =>
      criteria || unfinished.length === 0
        ? Result.succeed(unfinished)
        : fail(NOTIFICATIONS, `originalUriBaseIds.${CRITERIA_BASE}の無い実行に、終えていない観点の知らせがあります`)
  )

interface Previous {
  readonly path: string
  readonly index: number | undefined
}

interface Entry {
  readonly path: string
  readonly side: DiffSide | undefined
  readonly roles: ReadonlyArray<string>
  readonly contents: string | undefined
  readonly previous: Previous | undefined
}

const sideOf = (base: string, diff: boolean): DiffSide | undefined | null => {
  if (!diff) return base === SOURCE_ROOT ? undefined : null

  return base === STATE_BASES.before ? "before" : base === STATE_BASES.after ? "after" : null
}

const readPreviousLocation = (value: unknown, path: string): Read<Previous> =>
  Result.gen(function* () {
    const location = yield* object(value, path)
    const base = yield* string(location["uriBaseId"], `${path}.uriBaseId`)

    if (base !== STATE_BASES.before) {
      return yield* fail(`${path}.uriBaseId`, `${STATE_BASES.before}ではありません(${base})`)
    }

    const file = yield* uriToPath(yield* nonEmptyString(location["uri"], `${path}.uri`), `${path}.uri`)

    if (!isSafeRelativePath(file)) {
      return yield* fail(`${path}.uri`, `${base}の中を指す相対パスではありません(${file})`)
    }

    return { path: file, index: yield* optional(location["index"], (v) => index(v, `${path}.index`)) }
  })

const reviewRunProps = (json: JsonObject): unknown => (isObject(json["properties"]) ? json["properties"]["reviewRun"] : undefined)

const readPrevious = (json: JsonObject, path: string): Read<Previous | undefined> => {
  const props = reviewRunProps(json)
  const previous = isObject(props) ? props["previous"] : undefined

  return optional(previous, (value) => readPreviousLocation(value, `${path}.properties.reviewRun.previous`))
}

const readRoles = (value: unknown, path: string): Read<ReadonlyArray<string>> =>
  value === undefined ? Result.succeed([]) : arrayOf(value, path, string)

interface EntryLocation {
  readonly file: string
  readonly base: string
  readonly side: DiffSide | undefined
}

const readEntryLocation = (json: JsonObject, path: string, diff: boolean): Read<EntryLocation> =>
  Result.gen(function* () {
    const location = yield* object(json["location"], `${path}.location`)
    const base = yield* string(location["uriBaseId"], `${path}.location.uriBaseId`)
    const side = sideOf(base, diff)

    if (side === null) {
      const expected = diff ? `${STATE_BASES.before}か${STATE_BASES.after}` : SOURCE_ROOT

      return yield* fail(`${path}.location.uriBaseId`, `${expected}ではありません(${base})`)
    }

    const uriPath = `${path}.location.uri`

    return { file: yield* uriToPath(yield* nonEmptyString(location["uri"], uriPath), uriPath), base, side }
  })

const readEntryContents = (raw: unknown, path: string): Read<string | undefined> =>
  optional(raw, (value) =>
    Result.flatMap(object(value, `${path}.contents`), (contents) => string(contents["text"], `${path}.contents.text`))
  )

const readEntry = (value: unknown, path: string, diff: boolean): Read<Entry> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const { file, base, side } = yield* readEntryLocation(json, path, diff)
    const contents = yield* readEntryContents(json["contents"], path)

    if (contents === undefined ? !isWorkspacePath(file) : !isSafeRelativePath(file)) {
      return yield* fail(`${path}.location.uri`, `${base}の中を指す相対パスではありません(${file})`)
    }

    return {
      path: file,
      side,
      roles: yield* readRoles(json["roles"], `${path}.roles`),
      contents,
      previous: yield* readPrevious(json, path)
    }
  })

interface Snapshot {
  readonly index: number
  readonly contents: string
}

interface Artifacts {
  readonly entries: ReadonlyArray<Entry>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly internal: ReadonlyArray<Snapshot | undefined>
}

const readArtifacts = (value: unknown, diff: boolean): Read<Artifacts> =>
  Result.map(
    arrayOf(value, `${RUN}.artifacts`, (entry, path) => readEntry(entry, path, diff)),
    (entries) => {
      const artifacts: Array<Artifact> = []

      const internal = entries.map(({ side, path, contents }): Snapshot | undefined =>
        contents === undefined ? undefined : { index: artifacts.push({ side, path, contents }) - 1, contents }
      )

      return { entries, artifacts, internal }
    }
  )

const snapshotAt = (artifacts: Artifacts, value: unknown, path: string): Read<Snapshot> =>
  Result.flatMap(index(value, path), (at) => {
    const internal = artifacts.internal[at]

    if (at >= artifacts.entries.length) return fail(path, "artifactsの範囲の外です")

    return internal === undefined ? fail(path, `artifacts[${at}]にcontents.textがありません`) : Result.succeed(internal)
  })

const entryMatches = (entry: Entry, file: string, base: string): boolean => entry.path === file && baseIdOf(entry.side) === base

interface Reference {
  readonly file: string
  readonly base: string
  readonly at: number | undefined
}

const readReferenceFields = (json: JsonObject, path: string, indexed: boolean): Read<Reference> =>
  Result.gen(function* () {
    const base = yield* string(json["uriBaseId"], `${path}.uriBaseId`)
    const file = yield* uriToPath(yield* nonEmptyString(json["uri"], `${path}.uri`), `${path}.uri`)
    const raw = json["index"]

    return { file, base, at: indexed || raw !== undefined ? yield* index(raw, `${path}.index`) : undefined }
  })

const resolveReference = (artifacts: Artifacts, { file, base, at }: Reference, path: string): Read<number> => {
  if (at === undefined) {
    const found = artifacts.entries.findIndex((entry) => entryMatches(entry, file, base))

    return found === -1 ? fail(path, `uriとuriBaseIdの指すファイルがartifactsにありません(${base} ${file})`) : Result.succeed(found)
  }

  const entry = artifacts.entries[at]

  if (entry === undefined) return fail(`${path}.index`, "artifactsの範囲の外です")

  return entryMatches(entry, file, base)
    ? Result.succeed(at)
    : fail(path, `uriとuriBaseIdが、indexの指すartifacts[${at}]と違います(${base} ${file})`)
}

const readReference = (value: unknown, path: string, artifacts: Artifacts, indexed: boolean): Read<number> =>
  Result.flatMap(
    Result.flatMap(object(value, path), (json) => readReferenceFields(json, path, indexed)),
    (reference) => resolveReference(artifacts, reference, path)
  )

const readGuid = (value: unknown, path: string): Read<string> =>
  Result.flatMap(string(value, path), (text) => (isGuid(text) ? Result.succeed(text) : fail(path, GUID_EXPECTED)))

const REPLY_FIELDS = {
  InvalidId: "id",
  InvalidTime: "timeUtc",
  EmptyAuthor: "author.name",
  AgentCannotDismiss: "state",
  EmptyText: "message.text"
} as const satisfies Readonly<Record<ReplyValidationError["kind"], string>>

const readReply = (value: unknown, path: string): Read<Reply> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const author = yield* object(json["author"], `${path}.author`)
    const state = yield* optional(json["state"], (v) => oneOf(v, FINDING_STATES, `${path}.state`))

    const input = {
      id: yield* string(json["id"], `${path}.id`),
      time: yield* string(json["timeUtc"], `${path}.timeUtc`),
      author: {
        name: yield* string(author["name"], `${path}.author.name`),
        kind: yield* oneOf(author["kind"], AUTHOR_KINDS, `${path}.author.kind`)
      },
      action: actionOfState(state),
      text: yield* string((yield* object(json["message"], `${path}.message`))["text"], `${path}.message.text`)
    }

    return yield* Result.mapError(createReply(input), (error) => `${path}.${REPLY_FIELDS[error.kind]}: ${responseErrorMessage(error)}`)
  })

export const rawReplies = (result: JsonObject): unknown => {
  const props = reviewRunProps(result)

  return isObject(props) ? props["replies"] : undefined
}

const firstRepeated = (replies: ReadonlyArray<Reply>): number => {
  const seen = new Set<string>()

  return replies.findIndex((reply) => {
    const known = seen.has(reply.id)
    seen.add(reply.id)

    return known
  })
}

const readReplies = (json: JsonObject, path: string): Read<ReadonlyArray<Reply>> =>
  Result.gen(function* () {
    const repliesPath = `${path}.properties.reviewRun.replies`
    const replies = (yield* optional(rawReplies(json), (value) => arrayOf(value, repliesPath, readReply))) ?? []
    const repeated = firstRepeated(replies)

    return repeated === -1 ? sortReplies(replies) : yield* fail(`${repliesPath}[${repeated}].id`, "前の返信と同じidです")
  })

export const isManagedSuppression = (value: unknown): boolean =>
  isObject(value) && value["kind"] === MANAGED_SUPPRESSION.kind && value["status"] === MANAGED_SUPPRESSION.status

const readJustification = (value: unknown, path: string): Read<string> =>
  Result.flatMap(object(value, path), (json) => string(json["justification"], `${path}.justification`))

const checkSuppressions = (json: JsonObject, path: string, reason: string | undefined): Read<void> =>
  Result.gen(function* () {
    const suppressionsPath = `${path}.suppressions`
    const items = (yield* optional(json["suppressions"], (v) => array(v, suppressionsPath))) ?? []

    const managed = yield* Result.all(
      items.flatMap((item, at) => (isManagedSuppression(item) ? [readJustification(item, `${suppressionsPath}[${at}]`)] : []))
    )

    if (reason === undefined) {
      return managed.length === 0 ? undefined : yield* fail(suppressionsPath, "予定なしとしてクローズしていない指摘に抑制があります")
    }

    return managed.length === 1 && managed[0] === reason
      ? undefined
      : yield* fail(suppressionsPath, "最後に予定なしとしてクローズした返信の理由と一致する抑制要素が1件ではありません")
  })

const single = (value: unknown, path: string): Read<unknown> =>
  Result.flatMap(array(value, path), (items) => (items.length === 1 ? Result.succeed(items[0]) : fail(path, "要素が1つではありません")))

interface FixTarget {
  readonly entry: number
  readonly contents: string
  readonly region: Region
}

interface ReadReplacement {
  readonly deletedRegion: Region
  readonly insertedContent: string | undefined
}

interface ReadChange {
  readonly entry: number
  readonly replacements: ReadonlyArray<ReadReplacement>
}

interface ReadFix {
  readonly description: string | undefined
  readonly changes: ReadonlyArray<ReadChange>
}

const readDeletedRegion = (value: unknown, path: string, contents: string | undefined): Read<Region> =>
  contents === undefined ? readRegion(value, path) : readRegionIn(value, path, contents)

const readReplacement = (value: unknown, path: string, contents: string | undefined): Read<ReadReplacement> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const inserted = yield* optional(json["insertedContent"], (v) => object(v, `${path}.insertedContent`))

    return {
      deletedRegion: yield* readDeletedRegion(json["deletedRegion"], `${path}.deletedRegion`, contents),
      insertedContent: inserted === undefined ? undefined : yield* string(inserted["text"], `${path}.insertedContent.text`)
    }
  })

const readChange = (value: unknown, path: string, artifacts: Artifacts): Read<ReadChange> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const entry = yield* readReference(json["artifactLocation"], `${path}.artifactLocation`, artifacts, false)
    const contents = artifacts.entries[entry]?.contents

    return {
      entry,
      replacements: yield* arrayOf(json["replacements"], `${path}.replacements`, (item, itemPath) =>
        readReplacement(item, itemPath, contents)
      )
    }
  })

const readFixProposal = (value: unknown, path: string, artifacts: Artifacts): Read<ReadFix> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    return {
      description: yield* optional(json["description"], (v) => readMessage(v, `${path}.description`)),
      changes: yield* arrayOf(json["artifactChanges"], `${path}.artifactChanges`, (item, itemPath) => readChange(item, itemPath, artifacts))
    }
  })

const onlyOne = <A>(items: ReadonlyArray<A> | undefined): A | undefined => (items?.length === 1 ? items[0] : undefined)

const supportedFix = (fixes: ReadonlyArray<ReadFix>, target: FixTarget): Fix | undefined => {
  const fix = onlyOne(fixes)
  const change = onlyOne(fix?.changes)
  const replacement = onlyOne(change?.replacements)

  if (fix?.description === undefined || change?.entry !== target.entry || replacement?.insertedContent === undefined) {
    return undefined
  }

  const lines = linesOfReplacement(target.contents, lineSpan(target.region), {
    deletedRegion: replacement.deletedRegion,
    insertedContent: replacement.insertedContent
  })

  return lines === undefined ? undefined : { description: fix.description, lines }
}

const readFixes = (json: JsonObject, path: string, artifacts: Artifacts, target: FixTarget): Read<{ readonly fix?: Fix }> =>
  Result.map(
    optional(json["fixes"], (v) => arrayOf(v, `${path}.fixes`, (item, itemPath) => readFixProposal(item, itemPath, artifacts))),
    (fixes = []) => {
      const fix = supportedFix(fixes, target)

      return fix === undefined ? {} : { fix }
    }
  )

const readRuleIndex = (json: JsonObject, path: string, ruleId: string, rules: ReadonlyArray<Rule>): Read<void> =>
  Result.flatMap(
    optional(json["ruleIndex"], (v) => index(v, `${path}.ruleIndex`)),
    (at) =>
      at === undefined || rules[at]?.id === ruleId ? Result.void : fail(`${path}.ruleIndex`, `tool.driver.rulesの${ruleId}を指していません`)
  )

interface FindingLocation {
  readonly entry: number
  readonly snapshot: Snapshot
  readonly region: Region
}

const readLocation = (json: JsonObject, path: string, artifacts: Artifacts): Read<FindingLocation> =>
  Result.gen(function* () {
    const locationPath = `${path}.locations[0]`
    const location = yield* object(yield* single(json["locations"], `${path}.locations`), locationPath)
    const physicalPath = `${locationPath}.physicalLocation`
    const physical = yield* object(location["physicalLocation"], physicalPath)
    const referencePath = `${physicalPath}.artifactLocation`
    const entry = yield* readReference(physical["artifactLocation"], referencePath, artifacts, true)
    const snapshot = yield* snapshotAt(artifacts, entry, `${referencePath}.index`)

    return { entry, snapshot, region: yield* readRegionIn(physical["region"], `${physicalPath}.region`, snapshot.contents) }
  })

const readFinding = (value: unknown, path: string, artifacts: Artifacts, rules: ReadonlyArray<Rule>): Read<Finding> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const ruleId = yield* nonEmptyString(json["ruleId"], `${path}.ruleId`)
    yield* readRuleIndex(json, path, ruleId, rules)
    const { entry, snapshot, region } = yield* readLocation(json, path, artifacts)

    const finding = {
      guid: yield* readGuid(json["guid"], `${path}.guid`),
      ruleId,
      level: yield* oneOf(json["level"], ["error", "warning", "note"], `${path}.level`),
      message: yield* readMessage(json["message"], `${path}.message`),
      artifactIndex: snapshot.index,
      region,
      ...(yield* readFixes(json, path, artifacts, { entry, contents: snapshot.contents, region })),
      replies: yield* readReplies(json, path)
    }

    yield* checkSuppressions(json, path, notPlannedReason(finding))

    return finding
  })

const readLabel = (json: JsonObject, path: string): Read<{ readonly label?: string }> =>
  Result.gen(function* () {
    const description = yield* optional(json["description"], (v) => object(v, `${path}.description`))

    return description === undefined ? {} : { label: yield* string(description["text"], `${path}.description.text`) }
  })

const readFolder = (uri: string, path: string): Read<string> =>
  Result.flatMap(uriToPath(uri === "./" ? uri : uri.replace(/\/$/u, ""), path), (folder) =>
    isWorkspacePath(folder) ? Result.succeed(folder) : fail(path, `ワークスペースの中のフォルダを指す相対パスではありません(${folder})`)
  )

const readState = (bases: JsonObject, name: string): Read<{ readonly label?: string; readonly workingTree?: string }> =>
  Result.gen(function* () {
    const path = `${RUN}.originalUriBaseIds.${name}`
    const json = yield* object(bases[name], path)
    const label = yield* readLabel(json, path)
    const uri = yield* optional(json["uri"], (v) => nonEmptyString(v, `${path}.uri`))

    return uri === undefined ? label : { ...label, workingTree: yield* readFolder(uri, `${path}.uri`) }
  })

const readCriteriaFolder = (bases: JsonObject): Read<string> =>
  Result.gen(function* () {
    const path = `${RUN}.originalUriBaseIds.${CRITERIA_BASE}`
    const json = yield* object(bases[CRITERIA_BASE], path)

    return yield* readFolder(yield* nonEmptyString(json["uri"], `${path}.uri`), `${path}.uri`)
  })

const statusOf = (role: ChangeRole, previous: Previous | undefined) =>
  role === "added" ? (previous === undefined ? "added" : "copied") : role

const readPair = (artifacts: Artifacts, entry: Entry, at: number): Read<ReadonlyArray<DiffPair>> =>
  Result.gen(function* () {
    const after = artifacts.internal[at]
    const role = CHANGE_ROLES.find((candidate) => entry.roles.includes(candidate))

    if (after === undefined || role === undefined) {
      return []
    }

    const previousPath = `${RUN}.artifacts[${at}].properties.reviewRun.previous`
    const before = entry.previous === undefined ? null : (yield* snapshotAt(artifacts, entry.previous.index, `${previousPath}.index`)).index
    const pair = diffPair(statusOf(role, entry.previous), before, after.index)

    return pair === undefined ? yield* fail(previousPath, `${role}ですが、変更前のファイルの情報がありません`) : [pair]
  })

const readEntryChange = (entry: Entry, at: number): Read<ReadonlyArray<DiffChange>> => {
  if (!entry.roles.includes("analysisTarget")) return Result.succeed([])

  if (entry.side === "before") {
    return entry.roles.includes("deleted")
      ? Result.succeed([{ status: "deleted", before: entry.path, after: null }])
      : fail(`${RUN}.artifacts[${at}].roles`, "変更前のファイルですが、deletedがありません")
  }

  const role = CHANGE_ROLES.find((candidate) => entry.roles.includes(candidate))

  if (role === undefined) {
    return fail(`${RUN}.artifacts[${at}].roles`, "変更の種類がありません")
  }

  const change = diffPair(statusOf(role, entry.previous), entry.previous?.path ?? null, entry.path)

  return change === undefined
    ? fail(`${RUN}.artifacts[${at}].properties.reviewRun.previous`, `${role}ですが、変更前のファイルの情報がありません`)
    : Result.succeed([change])
}

const readRevision = (value: unknown, path: string): Read<Revision> =>
  Result.flatMap(object(value, path), (json) => readRevisionFields(json, path))

const readAfter = (bases: JsonObject, run: JsonObject): Read<DiffState> =>
  Result.gen(function* () {
    const { workingTree, ...label } = yield* readState(bases, STATE_BASES.after)

    if (workingTree !== undefined) {
      return { ...label, workingTree }
    }

    const provenance = yield* array(run["versionControlProvenance"], `${RUN}.versionControlProvenance`)

    return { ...label, revision: yield* readRevision(provenance[0], `${RUN}.versionControlProvenance[0]`) }
  })

const readDiff = (run: JsonObject, bases: JsonObject, artifacts: Artifacts): Read<DiffInfo> =>
  Result.gen(function* () {
    const pairs = yield* Result.all(artifacts.entries.map((entry, at) => readPair(artifacts, entry, at)))
    const changes = yield* Result.all(artifacts.entries.map((entry, at) => readEntryChange(entry, at)))
    const props = yield* object((yield* object(run["properties"], `${RUN}.properties`))["reviewRun"], `${RUN}.properties.reviewRun`)
    const { label } = yield* readState(bases, STATE_BASES.before)
    const revision = yield* readRevision(props["baseRevision"], `${RUN}.properties.reviewRun.baseRevision`)

    return {
      before: label === undefined ? { revision } : { label, revision },
      after: yield* readAfter(bases, run),
      changes: sortChanges(changes.flat()),
      pairs: pairs.flat()
    }
  })

const hasAncestor = (path: string, paths: ReadonlySet<string>): boolean => {
  if (path === "") return false

  if (paths.has("")) return true

  for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
    if (paths.has(path.slice(0, slash))) return true
  }

  return false
}

const readTargets = (artifacts: Artifacts): ReadonlyArray<Target> => {
  const scanned = artifacts.entries.filter((entry) => entry.roles.includes("analysisTarget"))
  const paths = new Set(scanned.map((entry) => entry.path))

  return scanned
    .filter((entry) => !hasAncestor(entry.path, paths))
    .map((entry) => ({ path: entry.path, directory: entry.roles.includes("directory") }))
    .toSorted((left, right) => (left.path < right.path ? -1 : 1))
}

const readFiles = (artifacts: Artifacts): ReadonlyArray<string> =>
  [
    ...new Set(
      artifacts.entries
        .filter((entry) => entry.roles.includes("analysisTarget") && !entry.roles.includes("directory"))
        .map((entry) => entry.path)
    )
  ].toSorted()

const FORMAT_VERSION_PATH = "properties.reviewRun.formatVersion"

const readFormatVersion = (log: JsonObject): Read<void> =>
  Result.gen(function* () {
    yield* oneOf(log["version"], ["2.1.0"], "version")
    const properties = yield* object(log["properties"], "properties")
    const props = yield* object(properties["reviewRun"], "properties.reviewRun")
    const version = yield* positiveInteger(props["formatVersion"], FORMAT_VERSION_PATH)

    return version === FORMAT_VERSION
      ? undefined
      : yield* fail(FORMAT_VERSION_PATH, `このReviewdeskが読めない形式のバージョンです(${version})。読めるのは${FORMAT_VERSION}だけです`)
  })

const readRunGuid = (run: JsonObject): Read<string> =>
  Result.gen(function* () {
    const path = `${RUN}.automationDetails`
    const guid = yield* string((yield* object(run["automationDetails"], path))["guid"], `${path}.guid`)

    return isUuidV4(guid) ? guid : yield* fail(`${path}.guid`, UUID_V4_EXPECTED)
  })

const readTool = (driver: JsonObject) =>
  Result.gen(function* () {
    const version = yield* optional(driver["version"], (v) => string(v, `${DRIVER}.version`))
    const informationUri = yield* optional(driver["informationUri"], (v) => string(v, `${DRIVER}.informationUri`))

    return {
      name: yield* nonEmptyString(driver["name"], `${DRIVER}.name`),
      ...(version === undefined ? {} : { version }),
      ...(informationUri === undefined ? {} : { informationUri })
    }
  })

const readTimes = (invocation: JsonObject) =>
  Result.gen(function* () {
    const startTime = yield* utcDateTime(invocation["startTimeUtc"], `${INVOCATION}.startTimeUtc`)
    const endTime = yield* utcDateTime(invocation["endTimeUtc"], `${INVOCATION}.endTimeUtc`)

    if (Date.parse(endTime) < Date.parse(startTime)) {
      return yield* fail(`${INVOCATION}.endTimeUtc`, "開始の時刻(startTimeUtc)より前です")
    }

    return {
      startTime,
      endTime,
      successful: yield* boolean(invocation["executionSuccessful"], `${INVOCATION}.executionSuccessful`)
    }
  })

const readCriteria = (
  bases: JsonObject,
  read: ReadonlyArray<ReadRule>,
  unfinished: ReadonlyArray<string>
): Read<{ readonly criteria?: Criteria }> => {
  if (bases[CRITERIA_BASE] === undefined) return Result.succeed({})

  const documents = read.flatMap(({ rule, body }): ReadonlyArray<CriterionDocument> =>
    body === undefined ? [] : [{ ruleId: rule.id, body }]
  )

  return Result.map(readCriteriaFolder(bases), (folder) => ({ criteria: { folder, documents, unfinished } }))
}

const problemPath = (problem: RunProblem): string => {
  if (problem.kind === "NotHttpUri") {
    return problem.rule === undefined ? `${DRIVER}.informationUri` : `${DRIVER}.rules[${problem.rule}].helpUri`
  }

  if (problem.kind === "UnknownRule") return `${RUN}.results[${problem.finding}].ruleId`

  if (problem.kind === "DuplicateGuid") return `${RUN}.results[${problem.finding}].guid`

  if (problem.kind === "UnknownCriterion") {
    return problem.where === "unfinished" ? `${NOTIFICATIONS}[${problem.at}].associatedRule.id` : `${DRIVER}.rules`
  }

  return `${DRIVER}.rules[${problem.rule}].id`
}

const readParts = (log: JsonObject) =>
  Result.gen(function* () {
    yield* readFormatVersion(log)
    const run = yield* object(yield* single(log["runs"], "runs"), RUN)
    const driver = yield* object((yield* object(run["tool"], `${RUN}.tool`))["driver"], DRIVER)
    const invocation = yield* object(yield* single(run["invocations"], `${RUN}.invocations`), INVOCATION)
    yield* oneOf(run["columnKind"], ["utf16CodeUnits"], `${RUN}.columnKind`)
    const bases = (yield* optional(run["originalUriBaseIds"], (v) => object(v, `${RUN}.originalUriBaseIds`))) ?? {}
    const criteria = bases[CRITERIA_BASE] !== undefined
    const rules = yield* arrayOf(driver["rules"], `${DRIVER}.rules`, (value, path) => readRule(value, path, criteria))

    return { run, driver, invocation, bases, criteria, rules }
  })

export const readRun = (log: JsonObject): Read<ReviewRun> =>
  Result.gen(function* () {
    const { run, driver, invocation, bases, criteria, rules: read } = yield* readParts(log)
    const rules = read.map(({ rule }) => rule)
    const diff = bases[STATE_BASES.before] !== undefined
    const artifacts = yield* readArtifacts(run["artifacts"], diff)
    const unfinished = yield* readUnfinished(invocation, rules, criteria)

    const record = {
      guid: yield* readRunGuid(run),
      tool: yield* readTool(driver),
      ...(yield* readTimes(invocation)),
      rules,
      ...(yield* readCriteria(bases, read, unfinished)),
      artifacts: artifacts.artifacts,
      findings: yield* arrayOf(run["results"], `${RUN}.results`, (result, path) => readFinding(result, path, artifacts, rules))
    }

    const input = diff
      ? { ...record, kind: "diff" as const, diff: yield* readDiff(run, bases, artifacts) }
      : { ...record, kind: "paths" as const, targets: readTargets(artifacts), files: readFiles(artifacts) }

    return yield* Result.mapError(reviewRun(input), (problems) =>
      problems.map((problem) => `${problemPath(problem)}: ${runProblemMessage(problem)}`).join("\n")
    )
  })

export const parseSarif = (text: string): ParseResult =>
  Result.match(
    Result.flatMap(
      Result.flatMap(parseJson(text, "結果ファイル"), (log) => object(log, "結果ファイル")),
      readRun
    ),
    {
      onSuccess: (run): ParseResult => ({ ok: true, run }),
      onFailure: (reason): ParseResult => ({ ok: false, reason })
    }
  )
