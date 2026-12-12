import { Effect } from "effect"
import { joinPath } from "../core/paths.ts"
import type { FileAccessFailed, NoWorkspaceFolder } from "./errors.ts"
import { FileStore } from "./ports.ts"

const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([".git", ".svn", ".hg", "node_modules"])

export const walk = Effect.fn("walk")(function* (folder: string, exclude: ReadonlyArray<string>) {
  const store = yield* FileStore

  const visit = (relative: string): Effect.Effect<ReadonlyArray<string>, FileAccessFailed | NoWorkspaceFolder> =>
    Effect.gen(function* () {
      const entries = yield* store.list(joinPath(folder, relative))

      const nested = yield* Effect.forEach(entries, (entry): Effect.Effect<ReadonlyArray<string>, FileAccessFailed | NoWorkspaceFolder> => {
        const path = joinPath(relative, entry.name)

        if (entry.type === "directory") {
          return SKIPPED_FOLDERS.has(entry.name) || exclude.includes(joinPath(folder, path)) ? Effect.succeed([]) : visit(path)
        }

        return Effect.succeed(entry.type === "file" && !entry.name.includes("\\") ? [path] : [])
      })

      return nested.flat()
    })

  return (yield* visit("")).toSorted()
})
