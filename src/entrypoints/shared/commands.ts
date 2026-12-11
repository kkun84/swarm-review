import * as vscode from "vscode"
import { Cause, Effect, Option, Schema } from "effect"
import type { ManagedRuntime } from "effect"
import { errorMessage } from "../../layers/vscode/notifier.ts"
import type { RunCache } from "../../layers/vscode/viewer/run-cache.ts"
import { openTarget } from "../../layers/vscode/viewer/open.ts"
import { uriOf } from "../../layers/vscode/file-store.ts"
import { InvalidCommandArguments, UnexpectedFailure, type CommandError } from "../../services/errors.ts"
import { deleteRun, listRuns } from "../../services/history.ts"
import type { Entropy, FileStore, Settings } from "../../services/ports.ts"

export type AppServices = FileStore | Entropy | Settings
export type AppRuntime = ManagedRuntime.ManagedRuntime<AppServices, never>

/** コマンドのID、引数のSchema、処理のEffectを1組にした定義。 */
interface Command {
  readonly id: string
  readonly register: (runtime: AppRuntime) => vscode.Disposable
}

/** 型付きのエラーなら対応する文言を、想定外の欠陥ならログに詳細を残して一般的な文言を通知する。 */
export const reportFailures =
  (id: string) =>
  <A, R>(effect: Effect.Effect<A, CommandError, R>): Effect.Effect<void, never, R> =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const failure = Cause.findErrorOption(cause)
          if (Option.isSome(failure)) {
            yield* Effect.logWarning(`${id} failed`, failure.value)
            return void vscode.window.showErrorMessage(errorMessage(failure.value))
          }
          yield* Effect.logError(`${id} failed unexpectedly`, Cause.pretty(cause))
          return void vscode.window.showErrorMessage(errorMessage(new UnexpectedFailure({ command: id })))
        })
      ),
      Effect.asVoid
    )

/** コマンドを定義する。登録した関数は、引数をSchemaでdecodeしてから処理を実行する。 */
const defineCommand = <A>(
  id: string,
  args: Schema.Codec<A>,
  run: (args: A) => Effect.Effect<unknown, CommandError, AppServices>
): Command => ({
  id,
  register: (runtime) =>
    vscode.commands.registerCommand(id, (raw: unknown) =>
      runtime.runPromise(
        Schema.decodeUnknownEffect(args)(raw).pipe(
          Effect.mapError((issue) => new InvalidCommandArguments({ command: id, detail: String(issue) })),
          Effect.flatMap(run),
          reportFailures(id)
        )
      )
    )
})

/** 履歴を読み直してキャッシュに入れる。 */
export const refresh = (cache: RunCache): Effect.Effect<void, CommandError, AppServices> =>
  Effect.gen(function* () {
    cache.set(yield* listRuns())
  })

const OpenArgs = Schema.Struct({
  directory: Schema.String,
  artifact: Schema.optional(Schema.Finite),
  pair: Schema.optional(Schema.Finite),
  finding: Schema.optional(Schema.String)
})

/** ツリーの実行の行から渡される引数。 */
const RunNodeArgs = Schema.Struct({
  kind: Schema.Literal("run"),
  entry: Schema.Struct({ directory: Schema.String, id: Schema.String })
})

export const commands = (cache: RunCache): ReadonlyArray<Command> => [
  defineCommand("swarmReview.refresh", Schema.Unknown, () => refresh(cache)),
  defineCommand("swarmReview.open", OpenArgs, (target) => Effect.promise(() => openTarget(cache, target))),
  defineCommand("swarmReview.deleteRun", RunNodeArgs, ({ entry }) =>
    Effect.gen(function* () {
      const answer = yield* Effect.promise(() =>
        Promise.resolve(
          vscode.window.showWarningMessage(
            vscode.l10n.t("Delete the review {0}? It is moved to the trash.", entry.id),
            { modal: true },
            vscode.l10n.t("Delete")
          )
        )
      )
      if (answer === undefined) {
        return
      }
      yield* deleteRun(entry.directory)
      yield* refresh(cache)
    })
  ),
  defineCommand("swarmReview.revealRun", RunNodeArgs, ({ entry }) =>
    uriOf(entry.directory).pipe(
      Effect.flatMap((uri) => Effect.promise(() => Promise.resolve(vscode.commands.executeCommand("revealInExplorer", uri))))
    )
  )
]
