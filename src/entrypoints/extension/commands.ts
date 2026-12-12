import * as vscode from "vscode"
import { Cause, Effect, Option, Schema } from "effect"
import type { ManagedRuntime } from "effect"
import { errorMessage } from "../../layers/vscode/notifier.ts"
import { confirmAndDeleteRun } from "../../layers/vscode/viewer/delete-run.ts"
import { openTarget } from "../../layers/vscode/viewer/open.ts"
import type { RunCache } from "../../layers/vscode/viewer/run-cache.ts"
import { resolveIn } from "../../layers/vscode/file-store.ts"
import { findFolder, folderLayer, folderRef, inFolder, workspaceFolders } from "../../layers/vscode/workspace.ts"
import { FileAccessFailed, InvalidCommandArguments, NotARun, UnexpectedFailure, type CommandError } from "../../services/errors.ts"
import { checkRun, listRuns } from "../../services/history.ts"

export type AppRuntime = ManagedRuntime.ManagedRuntime<never, never>

interface Command {
  readonly id: string
  readonly register: (runtime: AppRuntime) => vscode.Disposable
}

export const reportFailures =
  (id: string) =>
  <A, R>(effect: Effect.Effect<A, CommandError, R>): Effect.Effect<void, never, R> =>
    effect.pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void
        }

        const failure = Cause.findErrorOption(cause)

        const logged = Option.isSome(failure)
          ? Effect.logWarning(`${id} failed`, failure.value).pipe(Effect.as(failure.value))
          : Effect.logError(`${id} failed unexpectedly`, Cause.pretty(cause)).pipe(Effect.as(new UnexpectedFailure({ command: id })))

        return logged.pipe(
          Effect.flatMap((error) =>
            Effect.sync(() => {
              void vscode.window.showErrorMessage(errorMessage(error))
            })
          )
        )
      }),
      Effect.asVoid
    )

const defineCommand = <A>(id: string, args: Schema.Codec<A>, run: (args: A) => Effect.Effect<unknown, CommandError>): Command => ({
  id,
  register: (runtime) =>
    vscode.commands.registerCommand(id, (...raw: ReadonlyArray<unknown>) =>
      runtime.runPromise(
        Schema.decodeUnknownEffect(args)(raw[0]).pipe(
          Effect.mapError((issue) => new InvalidCommandArguments({ command: id, detail: String(issue) })),
          Effect.flatMap(run),
          reportFailures(id)
        )
      )
    )
})

export const refresh = (cache: RunCache): Effect.Effect<void, CommandError> =>
  Effect.gen(function* () {
    const generation = cache.begin()

    const groups = yield* Effect.forEach(workspaceFolders(), (folder) =>
      listRuns().pipe(
        Effect.provide(folderLayer(folder)),
        Effect.map((runs) => ({ folder: folderRef(folder), runs }))
      )
    )

    cache.set(generation, groups)
  })

const OpenArgs = Schema.Struct({
  folder: Schema.String,
  directory: Schema.String,
  artifact: Schema.optional(Schema.Finite),
  pair: Schema.optional(Schema.Finite),
  finding: Schema.optional(Schema.String)
})

const RunNodeArgs = Schema.Struct({
  kind: Schema.Literal("run"),
  folder: Schema.Struct({ key: Schema.String }),
  entry: Schema.Struct({ directory: Schema.String, id: Schema.String })
})

export const commands = (cache: RunCache, extensionId: string): ReadonlyArray<Command> => [
  defineCommand("swarmReview.refresh", Schema.Unknown, () => refresh(cache)),
  defineCommand("swarmReview.openSettings", Schema.Unknown, () =>
    Effect.promise(() => Promise.resolve(vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${extensionId}`)))
  ),
  defineCommand("swarmReview.open", OpenArgs, (target) =>
    Effect.fromNullishOr(cache.run(target.folder, target.directory)).pipe(
      Effect.mapError(() => new NotARun({ directory: target.directory })),
      Effect.flatMap((run) =>
        Effect.tryPromise({
          try: () => openTarget(run, target),
          catch: (error) => new FileAccessFailed({ path: target.directory, detail: String(error) })
        })
      ),
      Effect.filterOrFail(
        (opened) => opened,
        () => new InvalidCommandArguments({ command: "swarmReview.open", detail: "no such file in the review" })
      )
    )
  ),
  defineCommand("swarmReview.deleteRun", RunNodeArgs, ({ folder, entry }) =>
    confirmAndDeleteRun(folder.key, entry).pipe(Effect.flatMap((deleted) => (deleted ? refresh(cache) : Effect.void)))
  ),
  defineCommand("swarmReview.revealRun", RunNodeArgs, ({ folder, entry }) =>
    Effect.gen(function* () {
      const directory = yield* inFolder(folder.key)(checkRun(entry.directory))
      const root = yield* findFolder(folder.key)
      yield* Effect.promise(() => Promise.resolve(vscode.commands.executeCommand("revealInExplorer", resolveIn(root.uri, directory))))
    })
  )
]
