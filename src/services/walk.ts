import { Effect } from "effect"
import { joinPath } from "../core/paths.ts"
import type { FileAccessFailed, NoWorkspaceFolder } from "./errors.ts"
import { FileStore } from "./ports.ts"

const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([".git", ".svn", ".hg", "node_modules"])

interface Walked {
  readonly files: ReadonlyArray<string>
  readonly unsupported: ReadonlyArray<string>
}

export const walk = Effect.fn("walk")(function* (folder: string, exclude: ReadonlyArray<string>) {
  const store = yield* FileStore

  const visit = (relative: string): Effect.Effect<Walked, FileAccessFailed | NoWorkspaceFolder> =>
    Effect.gen(function* () {
      const entries = yield* store.list(joinPath(folder, relative))

      const nested = yield* Effect.forEach(entries, (entry): Effect.Effect<Walked, FileAccessFailed | NoWorkspaceFolder> => {
        const path = joinPath(relative, entry.name)

        if (entry.type === "directory") {
          return SKIPPED_FOLDERS.has(entry.name) || exclude.includes(joinPath(folder, path))
            ? Effect.succeed({ files: [], unsupported: [] })
            : visit(path)
        }

        return Effect.succeed(
          entry.type === "file" && !entry.name.includes("\\") ? { files: [path], unsupported: [] } : { files: [], unsupported: [path] }
        )
      })

      return { files: nested.flatMap((item) => item.files), unsupported: nested.flatMap((item) => item.unsupported) }
    })

  const walked = yield* visit("")

  return { files: walked.files.toSorted(), unsupported: walked.unsupported.toSorted() } satisfies Walked
})
