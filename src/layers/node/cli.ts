import { isAbsolute, normalize, relative, resolve } from "node:path"
import { parseArgs } from "node:util"
import { Cause, Effect, Exit, Match, Option } from "effect"
import { AFTER_DIR, BEFORE_DIR, DIFF_FILE } from "../../core/manifest.ts"
import { normalizePath } from "../../core/paths.ts"
import { beginRun } from "../../services/begin-run.ts"
import type { BeginError, FinishError } from "../../services/errors.ts"
import { finishRun, type FinishResult } from "../../services/finish-run.ts"
import { DEFAULT_HISTORY_FOLDER } from "../../services/settings.ts"
import { nodeFileStoreLayer } from "./file-store.ts"

const USAGE = `使い方:
  swarm-review.mjs begin --criteria <観点フォルダ> [--history <履歴フォルダ>] <ファイルかフォルダ...>
  swarm-review.mjs begin --criteria <観点フォルダ> [--history <履歴フォルダ>] --diff
  swarm-review.mjs finish [--partial] <作業フォルダ>`

const EXIT_FAILED = 1
const EXIT_USAGE = 2

const explain = Match.type<BeginError | FinishError>().pipe(
  Match.tagsExhaustive({
    NoWorkspaceFolder: () => "作業ディレクトリがありません",
    FileAccessFailed: (error) => `${error.path}を読み書きできません: ${error.detail}`,
    NoCriteria: (error) => `${error.folder}に観点ファイル(*.md)がありません。--criteriaで観点のフォルダを指定してください`,
    InvalidCriteria: (error) => `指摘ファイルの名前が重なる観点があります。観点ファイルの名前を変えてください: ${error.paths.join(", ")}`,
    InvalidTarget: (error) => error.detail,
    InvalidManifest: (error) =>
      `${error.workDirectory}の作業状態を読めません。beginが出力したworkDirectoryを指定してください: ${error.detail}`,
    InvalidFindings: (error) =>
      [
        "指摘ファイルか変更の一覧に誤りがあります。直してからもう一度finishを実行してください:",
        ...error.errors,
        ...(error.missing.length === 0 ? [] : [`指摘ファイルが無い観点もあります: ${error.missing.join(", ")}`])
      ].join("\n"),
    MissingFindings: (error) =>
      `指摘ファイルが無い観点があります。その観点のレビューを終えるか、--partialで未完了として保存してください: ${error.criteria.join(", ")}`
  })
)

type BeginOutput = {
  readonly ok: true
  readonly kind: "paths" | "diff"
  readonly workDirectory: string
  readonly criteria: ReadonlyArray<{ readonly id: string; readonly name: string; readonly file: string; readonly findings: string }>
} & (
  | { readonly targets: ReadonlyArray<string> }
  | { readonly beforeDirectory: string; readonly afterDirectory: string; readonly diffFile: string }
)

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
      diff: { type: "boolean", default: false },
      criteria: { type: "string" },
      history: { type: "string", default: DEFAULT_HISTORY_FOLDER },
      partial: { type: "boolean", default: false }
    }
  })

type Parsed = ReturnType<typeof parse>

const fromCwd = (cwd: string, path: string): string => (isAbsolute(path) ? relative(cwd, path) : path)

const begin = (
  { values, positionals }: Parsed,
  layer: ReturnType<typeof nodeFileStoreLayer>,
  version: string,
  cwd: string
): Promise<CliResult> => {
  if (values.criteria === undefined) {
    return usage("--criteriaで観点のフォルダを指定してください")
  }

  if (values.diff && positionals.length > 0) {
    return usage("--diffには対象を指定しません。比べる状態と変更の一覧は、beginの後でdiffFileに書きます")
  }

  const effect = beginRun({
    subject: values.diff ? { kind: "diff" } : { kind: "paths", targets: positionals.map((path) => fromCwd(cwd, path)) },
    criteriaFolder: values.criteria,
    historyFolder: values.history,
    tool: { name: "swarm-review", version }
  }).pipe(Effect.provide(layer))

  return run(effect, ({ workDirectory, manifest }) => {
    const inWork = (path: string): string => normalize(`${workDirectory}/${path}`)

    return {
      ok: true,
      kind: manifest.kind,
      workDirectory: normalize(workDirectory),
      ...(manifest.kind === "diff"
        ? { beforeDirectory: inWork(BEFORE_DIR), afterDirectory: inWork(AFTER_DIR), diffFile: inWork(DIFF_FILE) }
        : { targets: manifest.targets.map((target) => target.path) }),
      criteria: manifest.criteria.map((criterion) => ({
        id: criterion.id,
        name: criterion.name,
        file: inWork(criterion.snapshot),
        findings: inWork(criterion.findings)
      }))
    }
  })
}

const finish = ({ values, positionals }: Parsed, layer: ReturnType<typeof nodeFileStoreLayer>, cwd: string): Promise<CliResult> => {
  const [given, ...extra] = positionals

  if (given === undefined || extra.length > 0) {
    return usage("finishには作業フォルダを1つだけ指定してください")
  }

  const workDirectory = normalizePath(resolve(cwd, given))

  return run(finishRun({ workDirectory, partial: values.partial }).pipe(Effect.provide(layer)), (result) => ({ ok: true, ...result }))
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
    return begin(parsed, layer, version, cwd)
  }

  return command === "finish" ? finish(parsed, layer, cwd) : usage(`知らないコマンドです: ${command ?? "(なし)"}`)
}
