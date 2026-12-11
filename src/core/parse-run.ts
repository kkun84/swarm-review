import {
  array,
  boolean,
  fail,
  index,
  isObject,
  JsonError,
  nonEmptyString,
  object,
  oneOf,
  optional,
  parseJson,
  positiveInteger,
  string,
  type JsonObject
} from "./json-reader.ts"
import { isSafeRelativePath } from "./paths.ts"
import { isKnownEncoding } from "./text.ts"
import {
  FORMAT_VERSION,
  type Artifact,
  type Criterion,
  type DiffInfo,
  type DiffPair,
  type Finding,
  type Region,
  type ReviewKind,
  type ReviewRun
} from "./review-run.ts"

export type ParseResult =
  | { readonly ok: true; readonly run: ReviewRun }
  | { readonly ok: false; readonly reason: string; readonly newerFormat: boolean }

const KINDS: ReadonlyArray<ReviewKind> = ["file", "folder", "diff"]
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

const reviewRunProperties = (value: unknown, path: string): JsonObject =>
  object(object(object(value, path)["properties"], `${path}.properties`)["reviewRun"], `${path}.properties.reviewRun`)

const relativeUri = (value: unknown, path: string): string => {
  const uri = nonEmptyString(value, path)
  return isSafeRelativePath(uri) ? uri : fail(path, `実行ディレクトリの中を指す相対パスではありません(${uri})`)
}

export const readRegion = (value: unknown, path: string): Region => {
  const json = object(value, path)
  const startLine = positiveInteger(json["startLine"], `${path}.startLine`)
  const startColumn = optional(json["startColumn"], (v) => positiveInteger(v, `${path}.startColumn`))
  const endLine = optional(json["endLine"], (v) => positiveInteger(v, `${path}.endLine`))
  const endColumn = optional(json["endColumn"], (v) => positiveInteger(v, `${path}.endColumn`))
  const lastLine = endLine ?? startLine
  if (lastLine < startLine) {
    return fail(path, "終了行が開始行より前です")
  }
  if (lastLine === startLine && startColumn !== undefined && endColumn !== undefined && endColumn < startColumn) {
    return fail(path, "終了列が開始列より前です")
  }
  return {
    startLine,
    ...(startColumn === undefined ? {} : { startColumn }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(endColumn === undefined ? {} : { endColumn })
  }
}

const readCriterion = (value: unknown, path: string): Criterion => {
  const json = object(value, path)
  const props = reviewRunProperties(json, path)
  return {
    id: nonEmptyString(json["id"], `${path}.id`),
    name: optional(json["name"], (v) => string(v, `${path}.name`)) ?? nonEmptyString(json["id"], `${path}.id`),
    snapshot: relativeUri(props["criteriaSnapshot"], `${path}.properties.reviewRun.criteriaSnapshot`),
    completed: optional(props["completed"], (v) => boolean(v, `${path}.properties.reviewRun.completed`)) ?? true
  }
}

const encodingOf = (value: unknown, path: string): string => {
  const encoding = nonEmptyString(value, path)
  return isKnownEncoding(encoding) ? encoding : fail(path, `知らない文字コードです(${encoding})`)
}

const unique = <A>(items: ReadonlyArray<A>, key: (item: A) => string, path: (at: number) => string, what: string): ReadonlyArray<A> => {
  const seen = new Set<string>()
  for (const [at, item] of items.entries()) {
    const value = key(item)
    if (seen.has(value)) {
      return fail(path(at), `${what}が重複しています(${value})`)
    }
    seen.add(value)
  }
  return items
}

const readArtifact = (value: unknown, path: string): Artifact => {
  const json = object(value, path)
  const props = reviewRunProperties(json, path)
  return {
    uri: relativeUri(object(json["location"], `${path}.location`)["uri"], `${path}.location.uri`),
    originalPath: nonEmptyString(props["originalPath"], `${path}.properties.reviewRun.originalPath`),
    encoding: optional(json["encoding"], (v) => encodingOf(v, `${path}.encoding`)) ?? "utf-8",
    snapshotStored: boolean(props["snapshotStored"], `${path}.properties.reviewRun.snapshotStored`)
  }
}

const readFinding = (value: unknown, path: string, artifacts: ReadonlyArray<Artifact>, criteria: ReadonlyArray<Criterion>): Finding => {
  const json = object(value, path)
  const guid = nonEmptyString(json["guid"], `${path}.guid`)
  if (!UUID.test(guid)) {
    return fail(`${path}.guid`, `UUIDではありません(${guid})`)
  }
  const criterionId = nonEmptyString(json["ruleId"], `${path}.ruleId`)
  if (!criteria.some((criterion) => criterion.id === criterionId)) {
    return fail(`${path}.ruleId`, `tool.driver.rulesにありません(${criterionId})`)
  }
  const locations = array(json["locations"], `${path}.locations`)
  if (locations.length !== 1) {
    return fail(`${path}.locations`, "要素が1つではありません")
  }
  const physical = object(object(locations[0], `${path}.locations[0]`)["physicalLocation"], `${path}.locations[0].physicalLocation`)
  const locationPath = `${path}.locations[0].physicalLocation`
  const artifactLocation = object(physical["artifactLocation"], `${locationPath}.artifactLocation`)
  const artifactIndex = index(artifactLocation["index"], `${locationPath}.artifactLocation.index`)
  const artifact = artifacts[artifactIndex] ?? fail(`${locationPath}.artifactLocation.index`, "artifactsの範囲の外です")
  const uri = relativeUri(artifactLocation["uri"], `${locationPath}.artifactLocation.uri`)
  if (uri !== artifact.uri) {
    return fail(`${locationPath}.artifactLocation.uri`, `artifacts[${artifactIndex}]のuriと一致しません`)
  }
  const message = object(json["message"], `${path}.message`)
  const text = string(message["text"], `${path}.message.text`)
  return {
    guid,
    criterionId,
    level: optional(json["level"], (v) => oneOf(v, ["error", "warning", "note"], `${path}.level`)) ?? "warning",
    message: optional(message["markdown"], (v) => string(v, `${path}.message.markdown`)) ?? text,
    artifactIndex,
    region: readRegion(physical["region"], `${locationPath}.region`)
  }
}

const side = (value: unknown, path: string, artifacts: ReadonlyArray<Artifact>, name: "before" | "after"): number | null => {
  if (value === null) return null
  const at = index(value, path)
  const artifact = artifacts[at] ?? fail(path, "artifactsの範囲の外です")
  return artifact.uri.startsWith(`snapshot/${name}/`) ? at : fail(path, `artifacts[${at}]のuriがsnapshot/${name}/で始まりません`)
}

const readPair = (value: unknown, path: string, artifacts: ReadonlyArray<Artifact>): DiffPair => {
  const json = object(value, path)
  const pair: DiffPair = {
    path: nonEmptyString(json["path"], `${path}.path`),
    status: oneOf(json["status"], ["added", "deleted", "modified"], `${path}.status`),
    before: side(json["before"], `${path}.before`, artifacts, "before"),
    after: side(json["after"], `${path}.after`, artifacts, "after")
  }
  const expected = { added: [false, true], deleted: [true, false], modified: [true, true] }[pair.status]
  if ((pair.before !== null) !== expected[0] || (pair.after !== null) !== expected[1]) {
    return fail(path, `statusが${pair.status}なのにbeforeとafterの有無が合いません`)
  }
  return pair
}

const readDiff = (props: JsonObject, artifacts: ReadonlyArray<Artifact>, findings: ReadonlyArray<Finding>): DiffInfo => {
  const path = "runs[0].properties.reviewRun"
  const pairs = array(props["pairs"], `${path}.pairs`).map((pair, at) => readPair(pair, `${path}.pairs[${at}]`, artifacts))
  const paired = new Set(pairs.flatMap((pair) => [pair.before, pair.after]))
  const unpaired = findings.findIndex((finding) => !paired.has(finding.artifactIndex))
  if (unpaired !== -1) {
    return fail(`runs[0].results[${unpaired}]`, "pairsに無いファイルを指しています")
  }
  return {
    before: nonEmptyString(object(props["before"], `${path}.before`)["path"], `${path}.before.path`),
    after: nonEmptyString(object(props["after"], `${path}.after`)["path"], `${path}.after.path`),
    pairs
  }
}

const readRun = (log: JsonObject): ReviewRun => {
  if (log["version"] !== "2.1.0") {
    return fail("version", "2.1.0ではありません")
  }
  const runs = array(log["runs"], "runs")
  if (runs.length !== 1) {
    return fail("runs", "要素が1つではありません")
  }
  const run = object(runs[0], "runs[0]")
  if (run["columnKind"] !== "utf16CodeUnits") {
    return fail("runs[0].columnKind", "utf16CodeUnitsではありません")
  }
  const props = reviewRunProperties(run, "runs[0]")
  const kind = oneOf(props["kind"], KINDS, "runs[0].properties.reviewRun.kind")
  const driver = object(object(run["tool"], "runs[0].tool")["driver"], "runs[0].tool.driver")
  const invocation = object(array(run["invocations"], "runs[0].invocations")[0], "runs[0].invocations[0]")
  const artifacts = unique(
    array(run["artifacts"], "runs[0].artifacts").map((artifact, at) => readArtifact(artifact, `runs[0].artifacts[${at}]`)),
    (artifact) => artifact.uri,
    (at) => `runs[0].artifacts[${at}].location.uri`,
    "uri"
  )
  const criteria = unique(
    array(driver["rules"], "runs[0].tool.driver.rules").map((rule, at) => readCriterion(rule, `runs[0].tool.driver.rules[${at}]`)),
    (criterion) => criterion.id,
    (at) => `runs[0].tool.driver.rules[${at}].id`,
    "id"
  )
  const findings = unique(
    array(run["results"], "runs[0].results").map((result, at) => readFinding(result, `runs[0].results[${at}]`, artifacts, criteria)),
    (finding) => finding.guid.toLowerCase(),
    (at) => `runs[0].results[${at}].guid`,
    "guid"
  )
  if (kind === "diff") {
    const outside = artifacts.findIndex((artifact) => !/^snapshot\/(?:before|after)\//u.test(artifact.uri))
    if (outside !== -1) {
      return fail(`runs[0].artifacts[${outside}].location.uri`, "差分のレビューでは、snapshot/before/かsnapshot/after/で始めてください")
    }
  }
  return {
    kind,
    tool: {
      name: nonEmptyString(driver["name"], "runs[0].tool.driver.name"),
      version: optional(driver["version"], (v) => string(v, "runs[0].tool.driver.version")) ?? ""
    },
    startTime: nonEmptyString(invocation["startTimeUtc"], "runs[0].invocations[0].startTimeUtc"),
    endTime: nonEmptyString(invocation["endTimeUtc"], "runs[0].invocations[0].endTimeUtc"),
    successful: boolean(invocation["executionSuccessful"], "runs[0].invocations[0].executionSuccessful"),
    targets: array(props["targets"], "runs[0].properties.reviewRun.targets").map((target, at) =>
      string(target, `runs[0].properties.reviewRun.targets[${at}]`)
    ),
    criteria,
    artifacts,
    findings,
    ...(kind === "diff" ? { diff: readDiff(props, artifacts, findings) } : {})
  }
}

const formatVersionOf = (log: unknown): unknown => {
  const runs = isObject(log) ? log["runs"] : undefined
  const run: unknown = Array.isArray(runs) ? runs[0] : undefined
  const props = isObject(run) ? run["properties"] : undefined
  const reviewRun = isObject(props) ? props["reviewRun"] : undefined
  return isObject(reviewRun) ? reviewRun["formatVersion"] : undefined
}

export const parseSarif = (text: string): ParseResult => {
  try {
    const log = parseJson(text, "results.sarif")
    const version = formatVersionOf(log)
    if (typeof version === "number" && version > FORMAT_VERSION) {
      return { ok: false, reason: `新しい形式です(formatVersion ${version})`, newerFormat: true }
    }
    if (version !== FORMAT_VERSION) {
      return { ok: false, reason: "runs[0].properties.reviewRun.formatVersion: 1ではありません", newerFormat: false }
    }
    return { ok: true, run: readRun(object(log, "results.sarif")) }
  } catch (error) {
    if (error instanceof JsonError) {
      return { ok: false, reason: error.message, newerFormat: false }
    }
    throw error
  }
}
