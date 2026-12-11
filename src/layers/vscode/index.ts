import { Layer } from "effect"
import { EntropyLive, FileStoreLive } from "./file-store.ts"
import { LoggerLive } from "./logger.ts"
import { SettingsLive } from "./settings.ts"

export const vscodeLayer = Layer.mergeAll(LoggerLive, FileStoreLive, EntropyLive, SettingsLive)
