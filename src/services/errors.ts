import { Schema } from "effect"

/** ワークスペースのフォルダが開かれていない。 */
export class NoWorkspaceFolder extends Schema.TaggedError<NoWorkspaceFolder, { readonly brand: unique symbol }>()(
  "NoWorkspaceFolder",
  {}
) {}

/** ファイルを読み書きできなかった。パスはワークスペース(スキルでは作業ディレクトリ)からの相対パス。 */
export class FileAccessFailed extends Schema.TaggedError<FileAccessFailed, { readonly brand: unique symbol }>()("FileAccessFailed", {
  path: Schema.String,
  detail: Schema.String
}) {}

/** 観点ファイルが1つも無い。 */
export class NoCriteria extends Schema.TaggedError<NoCriteria, { readonly brand: unique symbol }>()("NoCriteria", {
  folder: Schema.String
}) {}

/** レビュー対象が無い、または種類に合わない。 */
export class InvalidTarget extends Schema.TaggedError<InvalidTarget, { readonly brand: unique symbol }>()("InvalidTarget", {
  detail: Schema.String
}) {}

/** UTF-8として読めないテキストファイルがある。`--encoding`で文字コードを指定する。 */
export class UnknownEncoding extends Schema.TaggedError<UnknownEncoding, { readonly brand: unique symbol }>()("UnknownEncoding", {
  paths: Schema.Array(Schema.String)
}) {}

/** 作業状態(`.work/manifest.json`)を読めない。`begin`をしていない実行かもしれない。 */
export class InvalidManifest extends Schema.TaggedError<InvalidManifest, { readonly brand: unique symbol }>()("InvalidManifest", {
  runDirectory: Schema.String,
  detail: Schema.String
}) {}

/** サブエージェントの指摘ファイルに誤りがある。 */
export class InvalidFindings extends Schema.TaggedError<InvalidFindings, { readonly brand: unique symbol }>()("InvalidFindings", {
  errors: Schema.Array(Schema.String)
}) {}

/** 指摘ファイルが無い観点がある。 */
export class MissingFindings extends Schema.TaggedError<MissingFindings, { readonly brand: unique symbol }>()("MissingFindings", {
  criteria: Schema.Array(Schema.String)
}) {}

/** コマンドの引数をSchemaでdecodeできなかった。 */
export class InvalidCommandArguments extends Schema.TaggedError<InvalidCommandArguments, { readonly brand: unique symbol }>()(
  "InvalidCommandArguments",
  {
    command: Schema.String,
    detail: Schema.String
  }
) {}

/** 想定外の欠陥でコマンドが失敗した。詳細はログにだけ残す。 */
export class UnexpectedFailure extends Schema.TaggedError<UnexpectedFailure, { readonly brand: unique symbol }>()("UnexpectedFailure", {
  command: Schema.String
}) {}

/** レビューを始めるときのエラー。 */
export type BeginError = NoWorkspaceFolder | FileAccessFailed | NoCriteria | InvalidTarget | UnknownEncoding

/** レビューを終えるときのエラー。 */
export type FinishError = NoWorkspaceFolder | FileAccessFailed | InvalidManifest | InvalidFindings | MissingFindings

/** ビューアーのコマンドの境界で利用者に知らせるエラー。 */
export type CommandError = NoWorkspaceFolder | FileAccessFailed | InvalidCommandArguments | UnexpectedFailure
