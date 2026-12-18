import { Schema } from "effect"
import { AUTHOR_KINDS, FINDING_STATES } from "../../core/finding-response.ts"
import type { CliCommand } from "./cli-scenarios.ts"

const Criterion = Schema.Struct({
  id: Schema.String,
  shortDescription: Schema.String,
  file: Schema.String,
  findings: Schema.String
})

const PathsBegin = Schema.Struct({
  ok: Schema.Literal(true),
  kind: Schema.Literal("paths"),
  workDirectory: Schema.String,
  criteria: Schema.Array(Criterion),
  targets: Schema.Array(Schema.String)
})

const DiffBegin = Schema.Struct({
  ok: Schema.Literal(true),
  kind: Schema.Literal("diff"),
  workDirectory: Schema.String,
  criteria: Schema.Array(Criterion),
  beforeDirectory: Schema.String,
  afterDirectory: Schema.String,
  diffFile: Schema.String,
  changesFile: Schema.String
})

const Check = Schema.Struct({ ok: Schema.Literal(true), findings: Schema.Finite })

const Finish = Schema.Struct({
  ok: Schema.Literal(true),
  resultFile: Schema.String,
  successful: Schema.Boolean,
  findings: Schema.Finite,
  missing: Schema.Array(Schema.String)
})

const ReplyOutput = Schema.Struct({
  id: Schema.String,
  timeUtc: Schema.String,
  author: Schema.Struct({ name: Schema.String, kind: Schema.Literals(AUTHOR_KINDS) }),
  message: Schema.Struct({ text: Schema.String }),
  state: Schema.optionalKey(Schema.Literals(FINDING_STATES))
})

const FindingOutput = Schema.Struct({
  guid: Schema.String,
  file: Schema.String,
  workspaceFile: Schema.optionalKey(Schema.String),
  startLine: Schema.Finite,
  endLine: Schema.Finite,
  criterion: Schema.String,
  level: Schema.Literals(["error", "warning", "note"]),
  message: Schema.String,
  state: Schema.Literals(FINDING_STATES),
  reason: Schema.optionalKey(Schema.String),
  requiresAction: Schema.Boolean,
  fix: Schema.optionalKey(Schema.Struct({ description: Schema.String, lines: Schema.Array(Schema.String) })),
  replies: Schema.Array(ReplyOutput),
  anchor: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("current"), startLine: Schema.Finite, endLine: Schema.Finite }),
      Schema.Struct({ kind: Schema.Literals(["outdated", "deleted"]) })
    ])
  )
})

const Findings = Schema.Struct({
  ok: Schema.Literal(true),
  resultFile: Schema.String,
  open: Schema.Finite,
  findings: Schema.Array(FindingOutput)
})

const Table = Schema.Struct({ ok: Schema.Literal(true), resultFile: Schema.String, output: Schema.String, rows: Schema.Finite })

const Reply = Schema.Struct({
  ok: Schema.Literal(true),
  resultFile: Schema.String,
  open: Schema.Finite,
  guid: Schema.String,
  reply: ReplyOutput
})

const ReviewBoard = Schema.Struct({
  ok: Schema.Literal(true),
  reviewRequest: Schema.Finite,
  diffRevision: Schema.Finite,
  comments: Schema.Finite,
  url: Schema.String
})

export const FailureOutput = Schema.Struct({ ok: Schema.Literal(false), error: Schema.String })

export const SUCCESS_OUTPUTS = {
  begin: Schema.Union([PathsBegin, DiffBegin]),
  check: Check,
  finish: Finish,
  findings: Findings,
  table: Table,
  reply: Reply,
  "review-board": ReviewBoard
} as const satisfies Readonly<Record<CliCommand, Schema.Top>>

export const SUCCESS_KEYS = {
  begin: [...new Set([...Object.keys(PathsBegin.fields), ...Object.keys(DiffBegin.fields)])],
  check: Object.keys(Check.fields),
  finish: Object.keys(Finish.fields),
  findings: Object.keys(Findings.fields),
  table: Object.keys(Table.fields),
  reply: Object.keys(Reply.fields),
  "review-board": Object.keys(ReviewBoard.fields)
} as const satisfies Readonly<Record<CliCommand, ReadonlyArray<string>>>

export const NESTED_KEYS = {
  begin: { "criteria[]": Object.keys(Criterion.fields) },
  findings: { "findings[]": Object.keys(FindingOutput.fields) },
  reply: { reply: Object.keys(ReplyOutput.fields) }
} as const
