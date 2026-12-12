import { parseArgs } from "node:util"
import { Cause, Effect, Exit, Match, Option } from "effect"
import type { Skipped } from "../../core/plan-run.ts"
import type { DiffSide } from "../../core/review-run.ts"
import { beginRun } from "../../services/begin-run.ts"
import type { BeginError, FinishError } from "../../services/errors.ts"
import { finishRun, type FinishResult } from "../../services/finish-run.ts"
import { DEFAULT_HISTORY_FOLDER } from "../../services/settings.ts"
import { nodeFileStoreLayer } from "./file-store.ts"

const USAGE = `使い方:
  swarm-review.mjs begin --kind file|folder|diff --criteria <観点フォルダ> [--history <履歴フォルダ>] [--encoding <文字コード>] <対象...>
  swarm-review.mjs finish [--partial] <実行ディレクトリ>`

const EXIT_FAILED = 1
const EXIT_USAGE = 2

const explain = Match.type<BeginError | FinishError>().pipe(
  Match.tagsExhaustive({
    NoWorkspaceFolder: () => "作業ディレクトリがありません",
    FileAccessFailed: (error) => `${error.path}を読み書きできません: ${error.detail}`,
    NoCriteria: (error) => `${error.folder}に観点ファイル(*.md)がありません。--criteriaで観点のフォルダを指定してください`,
    InvalidCriteria: (error) =>
      error.reason === "conflict"
        ? `指摘ファイルの名前が重なる観点があります。観点ファイルの名前を変えてください: ${error.paths.join(", ")}`
        : `UTF-8でない観点ファイルがあります。UTF-8で保存し直してください: ${error.paths.join(", ")}`,
    InvalidTarget: (error) => error.detail,
    UnknownEncoding: (error) =>
      error.encoding === undefined
        ? `UTF-8として読めないファイルがあります。--encodingで文字コード(例: shift_jis)を指定してください: ${error.paths.join(", ")}`
        : `${error.encoding}としても読めないファイルがあります。利用者に文字コードを確かめてください: ${error.paths.join(", ")}`,
    UnsupportedEncoding: (error) =>
      `--encodingの${error.encoding}は、知らない文字コードです。shift_jisやeuc-jpのような名前を指定してください`,
    InvalidManifest: (error) =>
      `${error.runDirectory}の作業状態を読めません。beginが出力したrunDirectoryを指定してください: ${error.detail}`,
    InvalidFindings: (error) =>
      [
        "指摘ファイルに誤りがあります。直してからもう一度finishを実行してください:",
        ...error.errors,
        ...(error.missing.length === 0 ? [] : [`指摘ファイルが無い観点もあります: ${error.missing.join(", ")}`])
      ].join("\n"),
    MissingFindings: (error) =>
      `指摘ファイルが無い観点があります。その観点のレビューを終えるか、--partialで未完了として保存してください: ${error.criteria.join(", ")}`
  })
)

interface BeginOutput {
  readonly ok: true
  readonly runDirectory: string
  readonly criteria: ReadonlyArray<{ readonly id: string; readonly name: string; readonly file: string; readonly findings: string }>
  readonly files: ReadonlyArray<{ readonly path: string; readonly side?: DiffSide; readonly snapshot: string }>
  readonly skipped: ReadonlyArray<Skipped>
}

type CliOutput = { readonly ok: false; readonly error: string } | BeginOutput | ({ readonly ok: true } & FinishResult)

export interface CliResult {
  readonly exitCode: number
  readonly output: CliOutput
}

const usage = (detail: string): Promise<CliResult> =>
  Promise.resolve({ exitCode: EXIT_USAGE, output: { ok: false, error: `${detail}\n${USAGE}` } })

const run = async <A>(effect: Effect.Effect<A, BeginError | FinishError>, render: (value: A) => CliOutput): Promise<CliResult> => {
  const exit = await Effect.runPromiseExit(effect)

  if (Exit.isSuccess(exit)) {
    return { exitCode: 0, output: render(exit.value) }
  }

  const failure = Cause.findErrorOption(exit.cause)

  return { exitCode: EXIT_FAILED, output: { ok: false, error: Option.isSome(failure) ? explain(failure.value) : Cause.pretty(exit.cause) } }
}

const parse = (args: ReadonlyArray<string>) =>
  parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      kind: { type: "string" },
      criteria: { type: "string" },
      history: { type: "string", default: DEFAULT_HISTORY_FOLDER },
      encoding: { type: "string" },
      partial: { type: "boolean", default: false }
    }
  })

type Parsed = ReturnType<typeof parse>

const begin = ({ values, positionals }: Parsed, layer: ReturnType<typeof nodeFileStoreLayer>, version: string): Promise<CliResult> => {
  if (values.kind !== "file" && values.kind !== "folder" && values.kind !== "diff") {
    return usage("--kindにはfile、folder、diffのどれかを指定してください")
  }

  if (values.criteria === undefined) {
    return usage("--criteriaで観点のフォルダを指定してください")
  }

  const effect = beginRun({
    kind: values.kind,
    targets: positionals,
    criteriaFolder: values.criteria,
    historyFolder: values.history,
    ...(values.encoding === undefined ? {} : { encoding: values.encoding }),
    tool: { name: "swarm-review", version }
  }).pipe(Effect.provide(layer))

  return run(effect, (result): BeginOutput => ({
    ok: true,
    runDirectory: result.runDirectory,
    criteria: result.manifest.criteria.map((criterion) => ({
      id: criterion.id,
      name: criterion.name,
      file: `${result.runDirectory}/${criterion.snapshot}`,
      findings: `${result.runDirectory}/${criterion.findings}`
    })),
    files: result.manifest.files.map((file) => ({
      path: file.path,
      ...("side" in file ? { side: file.side } : {}),
      snapshot: `${result.runDirectory}/${file.snapshot}`
    })),
    skipped: result.skipped
  }))
}

const finish = ({ values, positionals }: Parsed, layer: ReturnType<typeof nodeFileStoreLayer>): Promise<CliResult> => {
  const [runDirectory, ...extra] = positionals

  if (runDirectory === undefined || extra.length > 0) {
    return usage("finishには実行ディレクトリを1つだけ指定してください")
  }

  return run(finishRun({ runDirectory, partial: values.partial }).pipe(Effect.provide(layer)), (result) => ({ ok: true, ...result }))
}

export const main = (argv: ReadonlyArray<string>, cwd: string, version: string): Promise<CliResult> => {
  const [command, ...rest] = argv
  let parsed: Parsed

  try {
    parsed = parse(rest)
  } catch (error) {
    return usage(error instanceof Error ? error.message : String(error))
  }

  const layer = nodeFileStoreLayer(cwd)

  if (command === "begin") {
    return begin(parsed, layer, version)
  }

  return command === "finish" ? finish(parsed, layer) : usage(`知らないコマンドです: ${command ?? "(なし)"}`)
}
