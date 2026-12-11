import * as vscode from "vscode"
import { Effect, Layer, Schema } from "effect"
import { Settings } from "../../services/ports.ts"
import { DEFAULT_HISTORY_FOLDER, HistoryFolder } from "../../services/settings.ts"

/** 設定値をdecodeする。不正なら、拒んだ理由と値を警告としてログに残し、既定値を使う。 */
const decodeSetting = <A>(key: string, schema: Schema.Codec<A>, fallback: A): Effect.Effect<A> => {
  const raw: unknown = vscode.workspace.getConfiguration("swarmReview").get(key)
  return Schema.decodeUnknownEffect(schema)(raw).pipe(
    Effect.catch((error) =>
      Effect.logWarning(`swarmReview.${key} is invalid. Using the default.`, String(error), raw).pipe(Effect.as(fallback))
    )
  )
}

export const SettingsLive = Layer.succeed(Settings, {
  read: Effect.gen(function* () {
    return { historyFolder: yield* decodeSetting("historyFolder", HistoryFolder, DEFAULT_HISTORY_FOLDER) }
  })
})
