import { Schema } from "effect"

export class NoWorkspaceFolder extends Schema.TaggedError<NoWorkspaceFolder, { readonly brand: unique symbol }>()(
  "NoWorkspaceFolder",
  {}
) {}

export class FileAccessFailed extends Schema.TaggedError<FileAccessFailed, { readonly brand: unique symbol }>()("FileAccessFailed", {
  path: Schema.String,
  detail: Schema.String
}) {}

export class NoCriteria extends Schema.TaggedError<NoCriteria, { readonly brand: unique symbol }>()("NoCriteria", {
  folder: Schema.String
}) {}

export class InvalidTarget extends Schema.TaggedError<InvalidTarget, { readonly brand: unique symbol }>()("InvalidTarget", {
  detail: Schema.String
}) {}

export class UnknownEncoding extends Schema.TaggedError<UnknownEncoding, { readonly brand: unique symbol }>()("UnknownEncoding", {
  paths: Schema.Array(Schema.String),
  encoding: Schema.optional(Schema.String)
}) {}

export class UnsupportedEncoding extends Schema.TaggedError<UnsupportedEncoding, { readonly brand: unique symbol }>()(
  "UnsupportedEncoding",
  {
    encoding: Schema.String
  }
) {}

export class InvalidCriteria extends Schema.TaggedError<InvalidCriteria, { readonly brand: unique symbol }>()("InvalidCriteria", {
  reason: Schema.Literals(["conflict", "notUtf8"]),
  paths: Schema.Array(Schema.String)
}) {}

export class InvalidManifest extends Schema.TaggedError<InvalidManifest, { readonly brand: unique symbol }>()("InvalidManifest", {
  runDirectory: Schema.String,
  detail: Schema.String
}) {}

export class InvalidFindings extends Schema.TaggedError<InvalidFindings, { readonly brand: unique symbol }>()("InvalidFindings", {
  errors: Schema.Array(Schema.String),
  missing: Schema.Array(Schema.String)
}) {}

export class MissingFindings extends Schema.TaggedError<MissingFindings, { readonly brand: unique symbol }>()("MissingFindings", {
  criteria: Schema.Array(Schema.String)
}) {}

export class InvalidCommandArguments extends Schema.TaggedError<InvalidCommandArguments, { readonly brand: unique symbol }>()(
  "InvalidCommandArguments",
  {
    command: Schema.String,
    detail: Schema.String
  }
) {}

export class NotARun extends Schema.TaggedError<NotARun, { readonly brand: unique symbol }>()("NotARun", {
  directory: Schema.String
}) {}

export class UnexpectedFailure extends Schema.TaggedError<UnexpectedFailure, { readonly brand: unique symbol }>()("UnexpectedFailure", {
  command: Schema.String
}) {}

export type BeginError =
  | NoWorkspaceFolder
  | FileAccessFailed
  | NoCriteria
  | InvalidCriteria
  | InvalidTarget
  | UnknownEncoding
  | UnsupportedEncoding

export type FinishError = NoWorkspaceFolder | FileAccessFailed | InvalidManifest | InvalidFindings | MissingFindings

export type CommandError = NoWorkspaceFolder | FileAccessFailed | NotARun | InvalidCommandArguments | UnexpectedFailure
