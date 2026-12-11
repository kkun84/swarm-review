/**
 * スキルの書き出しスクリプト(`skills/swarm-review/scripts/swarm-review.mjs`)の本体。
 *
 * 結果は標準出力にJSONで書く。読み手はエージェントなので、成功も失敗も同じ形で、
 * 失敗には直し方の分かる文を入れる。
 */
import { parseArgs } from "node:util"
import { Cause, Effect, Exit, Match, Option } from "effect"
import { beginRun } from "../../services/begin-run.ts"
import type { BeginError, FinishError } from "../../services/errors.ts"
import { finishRun } from "../../services/finish-run.ts"
import { DEFAULT_HISTORY_FOLDER } from "../../services/settings.ts"
import { nodeFileStoreLayer } from "./file-store.ts"

const USAGE = `使い方:
  swarm-review.mjs begin --kind file|folder|diff --criteria <観点フォルダ> [--history <履歴フォルダ>] [--encoding <文字コード>] <対象...>
  swarm-review.mjs finish [--partial] <実行ディレクトリ>`

const explain = Match.type<BeginError | FinishError>().pipe(
  Match.tagsExhaustive({
    NoWorkspaceFolder: () => "作業ディレクトリがありません",
    FileAccessFailed: (error) => `${error.path}を読み書きできません: ${error.detail}`,
    NoCriteria: (error) => `${error.folder}に観点ファイル(*.md)がありません。--criteriaで観点のフォルダを指定してください`,
    InvalidTarget: (error) => error.detail,
    UnknownEncoding: (error) =>
      `UTF-8として読めないファイルがあります。--encodingで文字コード(例: shift_jis)を指定してください: ${error.paths.join(", ")}`,
    InvalidManifest: (error) =>
      `${error.runDirectory}の作業状態を読めません。beginが出力したrunDirectoryを指定してください: ${error.detail}`,
    InvalidFindings: (error) => `指摘ファイルに誤りがあります。直してからもう一度finishを実行してください:\n${error.errors.join("\n")}`,
    MissingFindings: (error) =>
      `指摘ファイルが無い観点があります。その観点のレビューを終えるか、--partialで未完了として保存してください: ${error.criteria.join(", ")}`
  })
)

const print = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value, undefined, 2)}\n`)
}

const run = async <A>(effect: Effect.Effect<A, BeginError | FinishError>, render: (value: A) => unknown): Promise<number> => {
  const exit = await Effect.runPromiseExit(effect)
  if (Exit.isSuccess(exit)) {
    print(render(exit.value))
    return 0
  }
  const failure = Cause.findErrorOption(exit.cause)
  print({ ok: false, error: Option.isSome(failure) ? explain(failure.value) : Cause.pretty(exit.cause) })
  return 1
}

/** 引数を読んでコマンドを実行し、終了コードを返す。 */
export const main = (argv: ReadonlyArray<string>, cwd: string, version: string): Promise<number> => {
  const [command, ...rest] = argv
  const { values, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      kind: { type: "string" },
      criteria: { type: "string" },
      history: { type: "string", default: DEFAULT_HISTORY_FOLDER },
      encoding: { type: "string" },
      partial: { type: "boolean", default: false }
    }
  })
  const layer = nodeFileStoreLayer(cwd)
  if (
    command === "begin" &&
    (values.kind === "file" || values.kind === "folder" || values.kind === "diff") &&
    values.criteria !== undefined
  ) {
    const effect = beginRun({
      kind: values.kind,
      targets: positionals,
      criteriaFolder: values.criteria,
      historyFolder: values.history,
      ...(values.encoding === undefined ? {} : { encoding: values.encoding }),
      tool: { name: "swarm-review", version }
    }).pipe(Effect.provide(layer))
    return run(effect, (result) => ({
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
        ...(file.side === undefined ? {} : { side: file.side }),
        snapshot: `${result.runDirectory}/${file.snapshot}`
      })),
      skipped: result.skipped
    }))
  }
  const [runDirectory] = positionals
  if (command === "finish" && runDirectory !== undefined) {
    return run(finishRun({ runDirectory, partial: values.partial }).pipe(Effect.provide(layer)), (result) => ({ ok: true, ...result }))
  }
  process.stderr.write(`${USAGE}\n`)
  return Promise.resolve(2)
}
