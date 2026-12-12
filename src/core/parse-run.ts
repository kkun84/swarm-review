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
  type JsonObject,
  type Read
} from "./json-reader.ts"
import { readRevision as readRevisionFields } from "./diff-spec.ts"
import { isWithin, isWorkspacePath } from "./paths.ts"
import {
  diffPair,
  FORMAT_VERSION,
  SOURCE_ROOT,
  STATE_BASES,
  type Artifact,
  type Criterion,
  type DiffInfo,
  type DiffPair,
  type DiffSide,
  type DiffBaseline,
  type DiffState,
  type Finding,
  type Region,
  type ReviewRun,
  type Revision
} from "./review-run.ts"

export type ParseResult =
  | { readonly ok: true; readonly run: ReviewRun }
  | { readonly ok: false; readonly reason: string; readonly newerFormat: boolean }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const UNSAFE = /[\\?#:]/u
const RUN = "runs[0]"
const PROPS = `${RUN}.properties.reviewRun`
const BASES = `${RUN}.originalUriBaseIds`
const PROVENANCE = `${RUN}.versionControlProvenance`
const CHANGE_ROLES = ["added", "modified", "renamed"] as const

type ChangeRole = (typeof CHANGE_ROLES)[number]

const decodeSegment = (segment: string): string | undefined =>
  Result.getOrUndefined(Result.try({ try: () => decodeURIComponent(segment), catch: (error) => error }))

const uriToPath = (uri: string): string | undefined => {
  if (uri === "./") return ""

  if (UNSAFE.test(uri)) return undefined

  const segments = uri
    .split("/")
    .map((segment) => (segment === "" || segment === "." || segment === ".." ? undefined : decodeSegment(segment)))

  return segments.every((segment) => segment !== undefined && !segment.includes("/") && !segment.includes("\\"))
    ? segments.join("/")
    : undefined
}

const relativeUri = (value: unknown, path: string): Read<{ readonly uri: string; readonly path: string }> =>
  Result.flatMap(nonEmptyString(value, path), (uri) => {
    const decoded = uriToPath(uri)

    return decoded === undefined ? fail(path, `相対パスを表すURIではありません(${uri})`) : Result.succeed({ uri, path: decoded })
  })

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

const PLACEHOLDER = /\{\{|\}\}|\{(\d+)\}/gu

const unescapeBraces = (text: string): string => text.replaceAll("{{", "{").replaceAll("}}", "}")

const unfenced = (markdown: string): string => /^(`{3,})markdown\n(?<body>[\s\S]*)\n\1$/u.exec(markdown)?.groups?.["body"] ?? markdown

const readHelp = (value: unknown, path: string): Read<string> =>
  value === undefined
    ? Result.succeed("")
    : Result.gen(function* () {
        const json = yield* object(value, path)
        const text = yield* string(json["text"], `${path}.text`)
        const markdown = yield* optional(json["markdown"], (v) => string(v, `${path}.markdown`))

        return markdown === undefined ? unescapeBraces(text) : unfenced(unescapeBraces(markdown))
      })

const readMessage = (value: unknown, path: string): Read<string> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const text = yield* string(json["text"], `${path}.text`)
    const values = (yield* optional(json["arguments"], (v) => arrayOf(v, `${path}.arguments`, string))) ?? []
    const missing = [...text.matchAll(PLACEHOLDER)].find(([, at]) => at !== undefined && Number(at) >= values.length)

    if (missing !== undefined) {
      return yield* fail(`${path}.arguments`, `${missing[0]}に当てる要素がありません`)
    }

    return text.replaceAll(PLACEHOLDER, (match, at: string | undefined) =>
      at === undefined ? match.slice(1) : (values[Number(at)] ?? match)
    )
  })

const readRule = (value: unknown, path: string): Read<Omit<Criterion, "completed">> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const id = yield* nonEmptyString(json["id"], `${path}.id`)

    return {
      id,
      name: (yield* optional(json["name"], (v) => string(v, `${path}.name`))) ?? id,
      help: yield* readHelp(json["help"], `${path}.help`)
    }
  })

const unfinishedRule = (value: unknown, path: string): Read<string | null> =>
  Result.gen(function* () {
    const json = yield* object(value, path)

    if (json["level"] !== "error" || json["associatedRule"] === undefined) {
      return null
    }

    const rule = yield* object(json["associatedRule"], `${path}.associatedRule`)

    return yield* nonEmptyString(rule["id"], `${path}.associatedRule.id`)
  })

const NOTIFICATIONS = `${RUN}.invocations[0].toolExecutionNotifications`

const readUnfinished = (value: unknown): Read<ReadonlyArray<string | null>> =>
  value === undefined ? Result.succeed([]) : arrayOf(value, NOTIFICATIONS, unfinishedRule)

const readCriteria = (driver: JsonObject, invocation: JsonObject): Read<ReadonlyArray<Criterion>> =>
  Result.gen(function* () {
    const rules = yield* unique(
      yield* arrayOf(driver["rules"], `${RUN}.tool.driver.rules`, readRule),
      (rule) => rule.id,
      (at) => `${RUN}.tool.driver.rules[${at}].id`,
      "id"
    )

    const unfinished = yield* readUnfinished(invocation["toolExecutionNotifications"])
    const [unknown] = unfinished.flatMap((id, at) => (id === null || rules.some((rule) => rule.id === id) ? [] : [{ id, at }]))

    if (unknown !== undefined) {
      return yield* fail(`${NOTIFICATIONS}[${unknown.at}].associatedRule.id`, `tool.driver.rulesにありません(${unknown.id})`)
    }

    return rules.map(({ id, name, help }) => ({ id, name, help, completed: !unfinished.includes(id) }))
  })

const unique = <A>(
  items: ReadonlyArray<A>,
  key: (item: A) => string,
  path: (at: number) => string,
  what: string
): Read<ReadonlyArray<A>> => {
  const keys = items.map((item) => key(item))
  const duplicate = keys.findIndex((value, at) => keys.indexOf(value) !== at)
  const value = keys[duplicate]

  return value === undefined ? Result.succeed(items) : fail(path(duplicate), `${what}が重複しています(${value})`)
}

interface Location {
  readonly uri: string
  readonly path: string
  readonly base: string
}

interface Entry {
  readonly location: Location
  readonly side: DiffSide | undefined
  readonly roles: ReadonlyArray<string>
  readonly contents: string | undefined
  readonly previous: unknown
}

const sideOf = (base: string, diff: boolean): DiffSide | undefined | null => {
  if (!diff) return base === SOURCE_ROOT ? undefined : null

  return base === STATE_BASES.before ? "before" : base === STATE_BASES.after ? "after" : null
}

const readLocationOf = (value: unknown, path: string): Read<Location> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const { uri, path: decoded } = yield* relativeUri(json["uri"], `${path}.uri`)

    return { uri, path: decoded, base: yield* nonEmptyString(json["uriBaseId"], `${path}.uriBaseId`) }
  })

const readEntry = (value: unknown, path: string, diff: boolean): Read<Entry> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const location = yield* readLocationOf(json["location"], `${path}.location`)
    const side = sideOf(location.base, diff)

    if (side === null) {
      const expected = diff ? `${STATE_BASES.before}か${STATE_BASES.after}` : SOURCE_ROOT

      return yield* fail(`${path}.location.uriBaseId`, `${expected}ではありません(${location.base})`)
    }

    const roles = (yield* optional(json["roles"], (v) => arrayOf(v, `${path}.roles`, string))) ?? []
    const contents = yield* optional(json["contents"], (v) => object(v, `${path}.contents`))
    const text = contents === undefined ? undefined : yield* string(contents["text"], `${path}.contents.text`)

    if (text !== undefined && location.path === "") {
      return yield* fail(`${path}.location.uri`, "ファイルを指していません")
    }

    const props = isObject(json["properties"]) ? json["properties"]["reviewRun"] : undefined

    return { location, side, roles, contents: text, previous: isObject(props) ? props["previous"] : undefined }
  })

interface Artifacts {
  readonly entries: ReadonlyArray<Entry>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly internal: ReadonlyArray<number | undefined>
}

const readArtifacts = (value: unknown, diff: boolean): Read<Artifacts> =>
  Result.gen(function* () {
    const entries = yield* unique(
      yield* arrayOf(value, `${RUN}.artifacts`, (entry, path) => readEntry(entry, path, diff)),
      (entry) => `${entry.location.base}:${entry.location.path}`,
      (at) => `${RUN}.artifacts[${at}].location`,
      "場所"
    )

    const kept = entries.flatMap((entry, at) => (entry.contents === undefined ? [] : [at]))
    const internal = entries.map((_, at) => (kept.includes(at) ? kept.indexOf(at) : undefined))

    const artifacts = entries.flatMap((entry) =>
      entry.contents === undefined ? [] : [{ side: entry.side, path: entry.location.path, contents: entry.contents }]
    )

    return { entries, artifacts, internal }
  })

const artifactAt = (artifacts: Artifacts, value: unknown, path: string): Read<readonly [number, Entry]> =>
  Result.flatMap(object(value, path), (json) =>
    Result.gen(function* () {
      const at = yield* index(json["index"], `${path}.index`)
      const entry = artifacts.entries[at]
      const internal = artifacts.internal[at]

      if (entry === undefined) {
        return yield* fail(`${path}.index`, "artifactsの範囲の外です")
      }

      if (internal === undefined) {
        return yield* fail(`${path}.index`, `artifacts[${at}]にcontents.textがありません`)
      }

      const location = yield* readLocationOf(json, path)

      if (location.uri !== entry.location.uri || location.base !== entry.location.base) {
        return yield* fail(path, `artifacts[${at}]とuriかuriBaseIdが違います`)
      }

      return [internal, entry] as const
    })
  )

const readLocation = (value: unknown, path: string, artifacts: Artifacts) =>
  Result.gen(function* () {
    const locations = yield* array(value, path)
    const [location, ...rest] = locations

    if (location === undefined || rest.length > 0) {
      return yield* fail(path, "要素が1つではありません")
    }

    const physicalPath = `${path}[0].physicalLocation`
    const physical = yield* object((yield* object(location, `${path}[0]`))["physicalLocation"], physicalPath)
    const [artifactIndex, entry] = yield* artifactAt(artifacts, physical["artifactLocation"], `${physicalPath}.artifactLocation`)

    return { artifactIndex, side: entry.side, region: yield* readRegion(physical["region"], `${physicalPath}.region`) }
  })

const readFinding = (value: unknown, path: string, artifacts: Artifacts, criteria: ReadonlyArray<Criterion>): Read<Finding> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const guid = yield* nonEmptyString(json["guid"], `${path}.guid`)

    if (!UUID.test(guid)) {
      return yield* fail(`${path}.guid`, `UUIDではありません(${guid})`)
    }

    const criterionId = yield* nonEmptyString(json["ruleId"], `${path}.ruleId`)

    if (!criteria.some((criterion) => criterion.id === criterionId)) {
      return yield* fail(`${path}.ruleId`, `tool.driver.rulesにありません(${criterionId})`)
    }

    const { artifactIndex, side, region } = yield* readLocation(json["locations"], `${path}.locations`, artifacts)

    if (side === "before") {
      return yield* fail(`${path}.locations`, `差分のレビューでは、指摘は変更後のファイル(${STATE_BASES.after})にだけ付けます`)
    }

    const message = yield* readMessage(json["message"], `${path}.message`)

    return {
      guid,
      criterionId,
      level: (yield* optional(json["level"], (v) => oneOf(v, ["error", "warning", "note"], `${path}.level`))) ?? "warning",
      message,
      artifactIndex,
      region
    }
  })

const readLabel = (json: JsonObject, path: string): Read<{ readonly label?: string }> =>
  Result.gen(function* () {
    const description = yield* optional(json["description"], (v) => object(v, `${path}.description`))
    const text = description === undefined ? undefined : yield* string(description["text"], `${path}.description.text`)

    return text === undefined || text === "" ? {} : { label: text }
  })

const readState = (bases: JsonObject, name: string): Read<{ readonly label?: string; readonly workingTree?: string }> =>
  Result.gen(function* () {
    const path = `${BASES}.${name}`
    const json = yield* object(bases[name], path)
    const label = yield* readLabel(json, path)

    if (json["uri"] === undefined) {
      return json["uriBaseId"] === undefined ? label : yield* fail(`${path}.uriBaseId`, "uriの無い時は書けません")
    }

    const uri = yield* nonEmptyString(json["uri"], `${path}.uri`)
    const folder = uri.endsWith("/") ? uriToPath(uri === "./" ? uri : uri.slice(0, -1)) : undefined

    if (folder === undefined || !isWorkspacePath(folder)) {
      return yield* fail(`${path}.uri`, `/で終わるワークスペースの中のフォルダの相対パスではありません(${uri})`)
    }

    if (json["uriBaseId"] !== SOURCE_ROOT) {
      return yield* fail(`${path}.uriBaseId`, `${SOURCE_ROOT}ではありません`)
    }

    return { ...label, workingTree: folder }
  })

const beforeOf = (artifacts: Artifacts, entry: Entry, path: string): Read<number | null> =>
  entry.previous === undefined
    ? Result.succeed(null)
    : Result.flatMap(artifactAt(artifacts, entry.previous, `${path}.properties.reviewRun.previous`), ([at, source]) =>
        source.side === "before" ? Result.succeed(at) : fail(`${path}.properties.reviewRun.previous`, "変更前のファイルを指していません")
      )

const samePathBefore = (artifacts: Artifacts, entry: Entry, role: ChangeRole, path: string): Read<number> => {
  const at = artifacts.entries.findIndex((candidate) => candidate.side === "before" && candidate.location.path === entry.location.path)
  const internal = artifacts.internal[at]

  return internal === undefined
    ? fail(`${path}.roles`, `${role}なのに、previousも、変更前の同じパスのファイルもありません(${entry.location.path})`)
    : Result.succeed(internal)
}

const readPair = (artifacts: Artifacts, entry: Entry, at: number): Read<ReadonlyArray<DiffPair>> =>
  Result.gen(function* () {
    const path = `${RUN}.artifacts[${at}]`
    const after = artifacts.internal[at]
    const roles = CHANGE_ROLES.filter((role) => entry.roles.includes(role))
    const [role, ...others] = roles

    if (entry.side !== "after" || after === undefined) {
      return []
    }

    if (entry.roles.includes("deleted") || others.length > 0) {
      return yield* fail(`${path}.roles`, "deletedを持つか、added、modified、renamedのうち2つ以上を持っています")
    }

    const before = yield* beforeOf(artifacts, entry, path)

    if (role === undefined) {
      return before === null ? [] : yield* fail(`${path}.properties.reviewRun.previous`, "変更の役割(roles)が無いファイルには書けません")
    }

    const status = statusOf(role, before)
    const pair = diffPair(status, status === "added" ? null : (before ?? (yield* samePathBefore(artifacts, entry, role, path))), after)

    return pair === undefined ? [] : [pair]
  })

const statusOf = (role: ChangeRole, before: number | null) => (role === "added" ? (before === null ? "added" : "copied") : role)

const reviewRunOf = (run: unknown): JsonObject | undefined => {
  const props = isObject(run) ? run["properties"] : undefined
  const reviewRun = isObject(props) ? props["reviewRun"] : undefined

  return isObject(reviewRun) ? reviewRun : undefined
}

const readRevision = (value: unknown, path: string): Read<Revision> =>
  Result.flatMap(object(value, path), (json) => readRevisionFields(json, path))

const readRevisionEntry = (value: unknown, path: string): Read<Revision> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const mappedTo = yield* object(json["mappedTo"], `${path}.mappedTo`)

    if (mappedTo["uri"] !== undefined || mappedTo["uriBaseId"] !== STATE_BASES.after) {
      return yield* fail(`${path}.mappedTo`, `uriBaseIdが${STATE_BASES.after}で、uriの無いものではありません`)
    }

    return yield* readRevision(json, path)
  })

const readAfterRevision = (run: JsonObject): Read<Revision | undefined> =>
  Result.gen(function* () {
    const [entry, ...rest] = (yield* optional(run["versionControlProvenance"], (v) => array(v, PROVENANCE))) ?? []

    if (rest.length > 0) {
      return yield* fail(PROVENANCE, "要素は変更後のリビジョンの1つだけです")
    }

    return entry === undefined ? entry : yield* readRevisionEntry(entry, `${PROVENANCE}[0]`)
  })

const readAfter = (bases: JsonObject, run: JsonObject): Read<DiffState> =>
  Result.gen(function* () {
    const { workingTree, ...label } = yield* readState(bases, STATE_BASES.after)
    const revision = yield* readAfterRevision(run)

    if (workingTree !== undefined) {
      return revision === undefined ? { ...label, workingTree } : yield* fail(PROVENANCE, "変更後が作業ツリーの時は書けません")
    }

    return revision === undefined
      ? yield* fail(`${BASES}.${STATE_BASES.after}.uri`, "変更後のリビジョンが無い時は、作業ツリーのフォルダをuriに書きます")
      : { ...label, revision }
  })

const readDiff = (run: JsonObject, artifacts: Artifacts): Read<DiffInfo> =>
  Result.gen(function* () {
    const bases = yield* object(run["originalUriBaseIds"], BASES)
    const pairs = yield* Result.all(artifacts.entries.map((entry, at) => readPair(artifacts, entry, at)))
    const path = `${BASES}.${STATE_BASES.before}`
    const json = yield* object(bases[STATE_BASES.before], path)

    if (json["uri"] !== undefined) {
      return yield* fail(`${path}.uri`, "変更前はコミットかリビジョンなので、フォルダのuriは書けません")
    }

    if (json["uriBaseId"] !== undefined) {
      return yield* fail(`${path}.uriBaseId`, "uriの無い時は書けません")
    }

    const label = yield* readLabel(json, path)

    const before: DiffBaseline = { ...label, revision: yield* readRevision(reviewRunOf(run)?.["baseRevision"], `${PROPS}.baseRevision`) }

    return { before, after: yield* readAfter(bases, run), pairs: pairs.flat() }
  })

const isDiff = (run: JsonObject): boolean =>
  isObject(run["originalUriBaseIds"]) && run["originalUriBaseIds"][STATE_BASES.before] !== undefined

const readTargets = (artifacts: Artifacts): ReadonlyArray<string> => {
  const scanned = artifacts.entries.filter((entry) => entry.roles.includes("analysisTarget")).map((entry) => entry.location.path)

  return scanned.filter((path) => !scanned.some((other) => other !== path && isWithin(path, other))).toSorted()
}

const readRun = (log: JsonObject): Read<ReviewRun> =>
  Result.gen(function* () {
    if (log["version"] !== "2.1.0") {
      return yield* fail("version", "2.1.0ではありません")
    }

    const runs = yield* array(log["runs"], "runs")

    if (runs.length !== 1) {
      return yield* fail("runs", "要素が1つではありません")
    }

    const run = yield* object(runs[0], RUN)

    if (run["columnKind"] !== "utf16CodeUnits") {
      return yield* fail(`${RUN}.columnKind`, "utf16CodeUnitsではありません")
    }

    const diff = isDiff(run)
    const driver = yield* object((yield* object(run["tool"], `${RUN}.tool`))["driver"], `${RUN}.tool.driver`)
    const invocation = yield* object((yield* array(run["invocations"], `${RUN}.invocations`))[0], `${RUN}.invocations[0]`)
    const artifacts = yield* readArtifacts(run["artifacts"], diff)
    const criteria = yield* readCriteria(driver, invocation)

    const findings = yield* unique(
      yield* arrayOf(run["results"], `${RUN}.results`, (result, path) => readFinding(result, path, artifacts, criteria)),
      (finding) => finding.guid.toLowerCase(),
      (at) => `${RUN}.results[${at}].guid`,
      "guid"
    )

    const record = {
      tool: {
        name: yield* nonEmptyString(driver["name"], `${RUN}.tool.driver.name`),
        version: (yield* optional(driver["version"], (v) => string(v, `${RUN}.tool.driver.version`))) ?? ""
      },
      startTime: yield* nonEmptyString(invocation["startTimeUtc"], `${RUN}.invocations[0].startTimeUtc`),
      endTime: yield* nonEmptyString(invocation["endTimeUtc"], `${RUN}.invocations[0].endTimeUtc`),
      successful: yield* boolean(invocation["executionSuccessful"], `${RUN}.invocations[0].executionSuccessful`),
      criteria,
      artifacts: artifacts.artifacts,
      findings
    }

    return diff
      ? { ...record, kind: "diff" as const, diff: yield* readDiff(run, artifacts) }
      : { ...record, kind: "paths" as const, targets: readTargets(artifacts) }
  })

const formatVersionOf = (log: unknown): unknown => {
  const runs = isObject(log) ? log["runs"] : undefined
  const run: unknown = Array.isArray(runs) ? runs[0] : undefined

  return reviewRunOf(run)?.["formatVersion"]
}

const failed = (reason: string): ParseResult => ({ ok: false, reason, newerFormat: false })

const formatProblem = (log: unknown): ParseResult | undefined => {
  const version = formatVersionOf(log)

  if (typeof version === "number" && version > FORMAT_VERSION) {
    return { ok: false, reason: `新しい形式です(formatVersion ${version})`, newerFormat: true }
  }

  return version === FORMAT_VERSION ? undefined : failed(`${PROPS}.formatVersion: ${FORMAT_VERSION}ではありません`)
}

export const parseSarif = (text: string): ParseResult => {
  const log = parseJson(text, "結果ファイル")

  if (Result.isFailure(log)) {
    return failed(log.failure)
  }

  return (
    formatProblem(log.success) ??
    Result.match(Result.flatMap(object(log.success, "結果ファイル"), readRun), {
      onSuccess: (run): ParseResult => ({ ok: true, run }),
      onFailure: failed
    })
  )
}
