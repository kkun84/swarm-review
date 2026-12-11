import { Layer } from "effect"
import { EntropyLive, FileStoreLive } from "./file-store.ts"
import { LoggerLive } from "./logger.ts"
import { SettingsLive } from "./settings.ts"

/** VS Code APIで書いた実装。desktop版とweb版の両方で動く。 */
export const vscodeLayer = Layer.mergeAll(LoggerLive, FileStoreLive, EntropyLive, SettingsLive)
