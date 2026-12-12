import * as vscode from "vscode"
import { Effect, Layer, Logger } from "effect"
import type * as LogLevel from "effect/LogLevel"

const methods = {
  Fatal: "error",
  Error: "error",
  Warn: "warn",
  Info: "info",
  Debug: "debug",
  Trace: "trace",
  All: "trace",
  None: "trace"
} as const satisfies Record<LogLevel.LogLevel, keyof vscode.LogOutputChannel>

export const LoggerLive = Layer.unwrap(
  Effect.gen(function* () {
    const channel = yield* Effect.acquireRelease(
      Effect.sync(() => vscode.window.createOutputChannel(vscode.l10n.t("Swarm Review"), { log: true })),
      (opened) =>
        Effect.sync(() => {
          opened.dispose()
        })
    )

    const logger = Logger.make<unknown, void>((options) => {
      channel[methods[options.logLevel]](Logger.formatSimple.log(options))
    })

    return Logger.layer([logger])
  })
)
