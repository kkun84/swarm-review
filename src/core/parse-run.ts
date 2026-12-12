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
import { isWithin } from "./paths.ts"
import {
  diffPair,
  SOURCE_ROOT,
  STATE_BASES,
  type Artifact,
  type Criterion,
  type DiffInfo,
  type DiffPair,
  type DiffSide,
  type DiffState,
  type Finding,
  type Region,
  type ReviewRun,
  type Revision,
  type Target
} from "./review-run.ts"

export type ParseResult = { readonly ok: true; readonly run: ReviewRun } | { readonly ok: false; readonly reason: string }

const RUN = "runs[0]"
const CHANGE_ROLES = ["added", "modified", "renamed"] as const

type ChangeRole = (typeof CHANGE_ROLES)[number]

const decodeSegment = (segment: string): string | undefined =>
  Result.getOrUndefined(Result.try({ try: () => decodeURIComponent(segment), catch: (error) => error }))

const uriToPath = (uri: string, path: string): Read<string> => {
  if (uri === "./") return Result.succeed("")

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

const PLACEHOLDER = /\{\{|\}\}|\{(\d+)\}/gu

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
  Result.flatMap(object(value, path), (json) =>
    Result.all({ id: nonEmptyString(json["id"], `${path}.id`), name: string(json["name"], `${path}.name`) })
  )

const unfinishedRule = (value: unknown, path: string): Read<string> =>
  Result.gen(function* () {
    const rule = yield* object((yield* object(value, path))["associatedRule"], `${path}.associatedRule`)

    return yield* nonEmptyString(rule["id"], `${path}.associatedRule.id`)
  })

const readCriteria = (driver: JsonObject, invocation: JsonObject): Read<ReadonlyArray<Criterion>> =>
  Result.gen(function* () {
    const rules = yield* arrayOf(driver["rules"], `${RUN}.tool.driver.rules`, readRule)
    const notifications = `${RUN}.invocations[0].toolExecutionNotifications`
    const unfinished = yield* arrayOf(invocation["toolExecutionNotifications"], notifications, unfinishedRule)

    return rules.map(({ id, name }) => ({ id, name, completed: !unfinished.includes(id) }))
  })

interface Entry {
  readonly path: string
  readonly side: DiffSide | undefined
  readonly roles: ReadonlyArray<string>
  readonly contents: string | undefined
  readonly previous: number | undefined
}

const sideOf = (base: string, diff: boolean): DiffSide | undefined | null => {
  if (!diff) return base === SOURCE_ROOT ? undefined : null

  return base === STATE_BASES.before ? "before" : base === STATE_BASES.after ? "after" : null
}

const readPrevious = (json: JsonObject, path: string): Read<number | undefined> => {
  const props = isObject(json["properties"]) ? json["properties"]["reviewRun"] : undefined
  const previous = isObject(props) ? props["previous"] : undefined
  const at = `${path}.properties.reviewRun.previous`

  return optional(previous, (value) => Result.flatMap(object(value, at), (location) => index(location["index"], `${at}.index`)))
}

const readEntry = (value: unknown, path: string, diff: boolean): Read<Entry> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const location = yield* object(json["location"], `${path}.location`)
    const base = yield* string(location["uriBaseId"], `${path}.location.uriBaseId`)
    const side = sideOf(base, diff)

    if (side === null) {
      const expected = diff ? `${STATE_BASES.before}か${STATE_BASES.after}` : SOURCE_ROOT

      return yield* fail(`${path}.location.uriBaseId`, `${expected}ではありません(${base})`)
    }

    const uriPath = `${path}.location.uri`
    const contents = yield* optional(json["contents"], (v) => object(v, `${path}.contents`))

    return {
      path: yield* uriToPath(yield* nonEmptyString(location["uri"], uriPath), uriPath),
      side,
      roles: (yield* optional(json["roles"], (v) => arrayOf(v, `${path}.roles`, string))) ?? [],
      contents: contents === undefined ? undefined : yield* string(contents["text"], `${path}.contents.text`),
      previous: yield* readPrevious(json, path)
    }
  })

interface Artifacts {
  readonly entries: ReadonlyArray<Entry>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly internal: ReadonlyArray<number | undefined>
}

const readArtifacts = (value: unknown, diff: boolean): Read<Artifacts> =>
  Result.map(
    arrayOf(value, `${RUN}.artifacts`, (entry, path) => readEntry(entry, path, diff)),
    (entries) => {
      const kept = entries.flatMap((entry, at) => (entry.contents === undefined ? [] : [at]))

      return {
        entries,
        artifacts: entries.flatMap(({ side, path, contents }) => (contents === undefined ? [] : [{ side, path, contents }])),
        internal: entries.map((_, at) => (kept.includes(at) ? kept.indexOf(at) : undefined))
      }
    }
  )

const snapshotAt = (artifacts: Artifacts, value: unknown, path: string): Read<number> =>
  Result.flatMap(index(value, path), (at) => {
    const internal = artifacts.internal[at]

    if (at >= artifacts.entries.length) return fail(path, "artifactsの範囲の外です")

    return internal === undefined ? fail(path, `artifacts[${at}]にcontents.textがありません`) : Result.succeed(internal)
  })

const readFinding = (value: unknown, path: string, artifacts: Artifacts, criteria: ReadonlyArray<Criterion>): Read<Finding> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const criterionId = yield* nonEmptyString(json["ruleId"], `${path}.ruleId`)

    if (!criteria.some((criterion) => criterion.id === criterionId)) {
      return yield* fail(`${path}.ruleId`, `tool.driver.rulesにありません(${criterionId})`)
    }

    const locationPath = `${path}.locations[0]`
    const location = yield* object((yield* array(json["locations"], `${path}.locations`))[0], locationPath)
    const physical = yield* object(location["physicalLocation"], `${locationPath}.physicalLocation`)
    const artifactLocation = yield* object(physical["artifactLocation"], `${locationPath}.physicalLocation.artifactLocation`)

    return {
      criterionId,
      level: yield* oneOf(json["level"], ["error", "warning", "note"], `${path}.level`),
      message: yield* readMessage(json["message"], `${path}.message`),
      artifactIndex: yield* snapshotAt(artifacts, artifactLocation["index"], `${locationPath}.physicalLocation.artifactLocation.index`),
      region: yield* readRegion(physical["region"], `${locationPath}.physicalLocation.region`)
    }
  })

const readLabel = (json: JsonObject, path: string): Read<{ readonly label?: string }> =>
  Result.gen(function* () {
    const description = yield* optional(json["description"], (v) => object(v, `${path}.description`))

    return description === undefined ? {} : { label: yield* string(description["text"], `${path}.description.text`) }
  })

const readState = (bases: JsonObject, name: string): Read<{ readonly label?: string; readonly workingTree?: string }> =>
  Result.gen(function* () {
    const path = `${RUN}.originalUriBaseIds.${name}`
    const json = yield* object(bases[name], path)
    const label = yield* readLabel(json, path)
    const uri = yield* optional(json["uri"], (v) => nonEmptyString(v, `${path}.uri`))

    return uri === undefined
      ? label
      : { ...label, workingTree: yield* uriToPath(uri === "./" ? uri : uri.replace(/\/$/u, ""), `${path}.uri`) }
  })

const statusOf = (role: ChangeRole, before: number | null) => (role === "added" ? (before === null ? "added" : "copied") : role)

const readPair = (artifacts: Artifacts, entry: Entry, at: number): Read<ReadonlyArray<DiffPair>> =>
  Result.gen(function* () {
    const after = artifacts.internal[at]
    const role = CHANGE_ROLES.find((candidate) => entry.roles.includes(candidate))

    if (after === undefined || role === undefined) {
      return []
    }

    const previousPath = `${RUN}.artifacts[${at}].properties.reviewRun.previous`
    const before = entry.previous === undefined ? null : yield* snapshotAt(artifacts, entry.previous, `${previousPath}.index`)
    const pair = diffPair(statusOf(role, before), before, after)

    return pair === undefined ? yield* fail(previousPath, `${role}なのにありません`) : [pair]
  })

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

const readDiff = (run: JsonObject, artifacts: Artifacts): Read<DiffInfo> =>
  Result.gen(function* () {
    const bases = yield* object(run["originalUriBaseIds"], `${RUN}.originalUriBaseIds`)
    const pairs = yield* Result.all(artifacts.entries.map((entry, at) => readPair(artifacts, entry, at)))
    const reviewRun = yield* object((yield* object(run["properties"], `${RUN}.properties`))["reviewRun"], `${RUN}.properties.reviewRun`)
    const { label } = yield* readState(bases, STATE_BASES.before)
    const revision = yield* readRevision(reviewRun["baseRevision"], `${RUN}.properties.reviewRun.baseRevision`)

    return {
      before: label === undefined ? { revision } : { label, revision },
      after: yield* readAfter(bases, run),
      pairs: pairs.flat()
    }
  })

const readTargets = (artifacts: Artifacts): ReadonlyArray<Target> => {
  const scanned = artifacts.entries.filter((entry) => entry.roles.includes("analysisTarget"))

  return scanned
    .filter((entry) => !scanned.some((other) => other.path !== entry.path && isWithin(entry.path, other.path)))
    .map((entry) => ({ path: entry.path, directory: entry.roles.includes("directory") }))
    .toSorted((left, right) => (left.path < right.path ? -1 : 1))
}

const readRun = (log: JsonObject): Read<ReviewRun> =>
  Result.gen(function* () {
    const run = yield* object((yield* array(log["runs"], "runs"))[0], RUN)
    const diff = run["originalUriBaseIds"] !== undefined
    const driver = yield* object((yield* object(run["tool"], `${RUN}.tool`))["driver"], `${RUN}.tool.driver`)
    const invocation = yield* object((yield* array(run["invocations"], `${RUN}.invocations`))[0], `${RUN}.invocations[0]`)
    const artifacts = yield* readArtifacts(run["artifacts"], diff)
    const criteria = yield* readCriteria(driver, invocation)

    const record = {
      tool: {
        name: yield* nonEmptyString(driver["name"], `${RUN}.tool.driver.name`),
        version: yield* string(driver["version"], `${RUN}.tool.driver.version`)
      },
      startTime: yield* nonEmptyString(invocation["startTimeUtc"], `${RUN}.invocations[0].startTimeUtc`),
      endTime: yield* nonEmptyString(invocation["endTimeUtc"], `${RUN}.invocations[0].endTimeUtc`),
      successful: yield* boolean(invocation["executionSuccessful"], `${RUN}.invocations[0].executionSuccessful`),
      criteria,
      artifacts: artifacts.artifacts,
      findings: yield* arrayOf(run["results"], `${RUN}.results`, (result, path) => readFinding(result, path, artifacts, criteria))
    }

    return diff
      ? { ...record, kind: "diff" as const, diff: yield* readDiff(run, artifacts) }
      : { ...record, kind: "paths" as const, targets: readTargets(artifacts) }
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
