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
import { isSafeRelativePath } from "./paths.ts"
import { isKnownEncoding } from "./text.ts"
import {
  diffPair,
  FORMAT_VERSION,
  type Artifact,
  type Criterion,
  type DiffInfo,
  type DiffPair,
  type DiffSide,
  type DiffStatus,
  type Finding,
  type Region,
  type ReviewKind,
  type ReviewRun
} from "./review-run.ts"

export type ParseResult =
  | { readonly ok: true; readonly run: ReviewRun }
  | { readonly ok: false; readonly reason: string; readonly newerFormat: boolean }

const KINDS: ReadonlyArray<ReviewKind> = ["file", "folder", "diff"]
const STATUSES: ReadonlyArray<DiffStatus> = ["added", "deleted", "modified"]
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const RUN = "runs[0]"
const PROPS = `${RUN}.properties.reviewRun`

const reviewRunProperties = (value: unknown, path: string): Read<JsonObject> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const props = yield* object(json["properties"], `${path}.properties`)

    return yield* object(props["reviewRun"], `${path}.properties.reviewRun`)
  })

const relativeUri = (value: unknown, path: string): Read<string> =>
  Result.flatMap(nonEmptyString(value, path), (uri) =>
    isSafeRelativePath(uri) ? Result.succeed(uri) : fail(path, `実行ディレクトリの中を指す相対パスではありません(${uri})`)
  )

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

const readCriterion = (value: unknown, path: string): Read<Criterion> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const props = yield* reviewRunProperties(json, path)
    const id = yield* nonEmptyString(json["id"], `${path}.id`)

    return {
      id,
      name: (yield* optional(json["name"], (v) => string(v, `${path}.name`))) ?? id,
      snapshot: yield* relativeUri(props["criteriaSnapshot"], `${path}.properties.reviewRun.criteriaSnapshot`),
      completed: (yield* optional(props["completed"], (v) => boolean(v, `${path}.properties.reviewRun.completed`))) ?? true
    }
  })

const encodingOf = (value: unknown, path: string): Read<string> =>
  Result.flatMap(nonEmptyString(value, path), (encoding) =>
    isKnownEncoding(encoding) ? Result.succeed(encoding) : fail(path, `知らない文字コードです(${encoding})`)
  )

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

const readArtifact = (value: unknown, path: string): Read<Artifact> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const props = yield* reviewRunProperties(json, path)
    const location = yield* object(json["location"], `${path}.location`)

    return {
      uri: yield* relativeUri(location["uri"], `${path}.location.uri`),
      originalPath: yield* nonEmptyString(props["originalPath"], `${path}.properties.reviewRun.originalPath`),
      encoding: (yield* optional(json["encoding"], (v) => encodingOf(v, `${path}.encoding`))) ?? "utf-8",
      snapshotStored: yield* boolean(props["snapshotStored"], `${path}.properties.reviewRun.snapshotStored`)
    }
  })

const artifactAt = (artifacts: ReadonlyArray<Artifact>, value: unknown, path: string): Read<readonly [number, Artifact]> =>
  Result.flatMap(index(value, path), (at) => {
    const artifact = artifacts[at]

    return artifact === undefined ? fail(path, "artifactsの範囲の外です") : Result.succeed([at, artifact] as const)
  })

const readLocation = (value: unknown, path: string, artifacts: ReadonlyArray<Artifact>) =>
  Result.gen(function* () {
    const locations = yield* array(value, path)
    const [location, ...rest] = locations

    if (location === undefined || rest.length > 0) {
      return yield* fail(path, "要素が1つではありません")
    }

    const physicalPath = `${path}[0].physicalLocation`
    const physical = yield* object((yield* object(location, `${path}[0]`))["physicalLocation"], physicalPath)
    const artifactLocation = yield* object(physical["artifactLocation"], `${physicalPath}.artifactLocation`)
    const [artifactIndex, artifact] = yield* artifactAt(artifacts, artifactLocation["index"], `${physicalPath}.artifactLocation.index`)
    const uri = yield* relativeUri(artifactLocation["uri"], `${physicalPath}.artifactLocation.uri`)

    if (uri !== artifact.uri) {
      return yield* fail(`${physicalPath}.artifactLocation.uri`, `artifacts[${artifactIndex}]のuriと一致しません`)
    }

    return { artifactIndex, region: yield* readRegion(physical["region"], `${physicalPath}.region`) }
  })

const readFinding = (value: unknown, path: string, artifacts: ReadonlyArray<Artifact>, criteria: ReadonlyArray<Criterion>): Read<Finding> =>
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

    const { artifactIndex, region } = yield* readLocation(json["locations"], `${path}.locations`, artifacts)
    const message = yield* object(json["message"], `${path}.message`)
    const text = yield* string(message["text"], `${path}.message.text`)

    return {
      guid,
      criterionId,
      level: (yield* optional(json["level"], (v) => oneOf(v, ["error", "warning", "note"], `${path}.level`))) ?? "warning",
      message: (yield* optional(message["markdown"], (v) => string(v, `${path}.message.markdown`))) ?? text,
      artifactIndex,
      region
    }
  })

const side = (value: unknown, path: string, artifacts: ReadonlyArray<Artifact>, name: DiffSide): Read<number | null> =>
  value === null
    ? Result.succeed(null)
    : Result.flatMap(artifactAt(artifacts, value, path), ([at, artifact]) =>
        artifact.uri.startsWith(`snapshot/${name}/`)
          ? Result.succeed(at)
          : fail(path, `artifacts[${at}]のuriがsnapshot/${name}/で始まりません`)
      )

const readPair = (value: unknown, path: string, artifacts: ReadonlyArray<Artifact>): Read<DiffPair> =>
  Result.gen(function* () {
    const json = yield* object(value, path)
    const pairPath = yield* nonEmptyString(json["path"], `${path}.path`)
    const status = yield* oneOf(json["status"], STATUSES, `${path}.status`)
    const before = yield* side(json["before"], `${path}.before`, artifacts, "before")
    const after = yield* side(json["after"], `${path}.after`, artifacts, "after")

    return diffPair(pairPath, status, before, after) ?? (yield* fail(path, `statusが${status}なのにbeforeとafterの有無が合いません`))
  })

const readDiff = (props: JsonObject, artifacts: ReadonlyArray<Artifact>, findings: ReadonlyArray<Finding>): Read<DiffInfo> =>
  Result.gen(function* () {
    const pairs = yield* arrayOf(props["pairs"], `${PROPS}.pairs`, (pair, path) => readPair(pair, path, artifacts))
    const paired = new Set(pairs.flatMap((pair) => [pair.before, pair.after]))
    const unpaired = findings.findIndex((finding) => !paired.has(finding.artifactIndex))

    if (unpaired !== -1) {
      return yield* fail(`${RUN}.results[${unpaired}]`, "pairsに無いファイルを指しています")
    }

    return {
      before: yield* nonEmptyString((yield* object(props["before"], `${PROPS}.before`))["path"], `${PROPS}.before.path`),
      after: yield* nonEmptyString((yield* object(props["after"], `${PROPS}.after`))["path"], `${PROPS}.after.path`),
      pairs
    }
  })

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

    const props = yield* reviewRunProperties(run, RUN)
    const kind = yield* oneOf(props["kind"], KINDS, `${PROPS}.kind`)
    const driver = yield* object((yield* object(run["tool"], `${RUN}.tool`))["driver"], `${RUN}.tool.driver`)
    const invocation = yield* object((yield* array(run["invocations"], `${RUN}.invocations`))[0], `${RUN}.invocations[0]`)

    const artifacts = yield* unique(
      yield* arrayOf(run["artifacts"], `${RUN}.artifacts`, readArtifact),
      (artifact) => artifact.uri,
      (at) => `${RUN}.artifacts[${at}].location.uri`,
      "uri"
    )

    const criteria = yield* unique(
      yield* arrayOf(driver["rules"], `${RUN}.tool.driver.rules`, readCriterion),
      (criterion) => criterion.id,
      (at) => `${RUN}.tool.driver.rules[${at}].id`,
      "id"
    )

    const findings = yield* unique(
      yield* arrayOf(run["results"], `${RUN}.results`, (result, path) => readFinding(result, path, artifacts, criteria)),
      (finding) => finding.guid.toLowerCase(),
      (at) => `${RUN}.results[${at}].guid`,
      "guid"
    )

    if (kind === "diff") {
      const outside = artifacts.findIndex((artifact) => !/^snapshot\/(?:before|after)\//u.test(artifact.uri))

      if (outside !== -1) {
        return yield* fail(
          `${RUN}.artifacts[${outside}].location.uri`,
          "差分のレビューでは、snapshot/before/かsnapshot/after/で始めてください"
        )
      }
    }

    const record = {
      tool: {
        name: yield* nonEmptyString(driver["name"], `${RUN}.tool.driver.name`),
        version: (yield* optional(driver["version"], (v) => string(v, `${RUN}.tool.driver.version`))) ?? ""
      },
      startTime: yield* nonEmptyString(invocation["startTimeUtc"], `${RUN}.invocations[0].startTimeUtc`),
      endTime: yield* nonEmptyString(invocation["endTimeUtc"], `${RUN}.invocations[0].endTimeUtc`),
      successful: yield* boolean(invocation["executionSuccessful"], `${RUN}.invocations[0].executionSuccessful`),
      targets: yield* arrayOf(props["targets"], `${PROPS}.targets`, string),
      criteria,
      artifacts,
      findings
    }

    return kind === "diff" ? { ...record, kind, diff: yield* readDiff(props, artifacts, findings) } : { ...record, kind }
  })

const formatVersionOf = (log: unknown): unknown => {
  const runs = isObject(log) ? log["runs"] : undefined
  const run: unknown = Array.isArray(runs) ? runs[0] : undefined
  const props = isObject(run) ? run["properties"] : undefined
  const reviewRun = isObject(props) ? props["reviewRun"] : undefined

  return isObject(reviewRun) ? reviewRun["formatVersion"] : undefined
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
  const log = parseJson(text, "results.sarif")

  if (Result.isFailure(log)) {
    return failed(log.failure)
  }

  return (
    formatProblem(log.success) ??
    Result.match(Result.flatMap(object(log.success, "results.sarif"), readRun), {
      onSuccess: (run): ParseResult => ({ ok: true, run }),
      onFailure: failed
    })
  )
}
