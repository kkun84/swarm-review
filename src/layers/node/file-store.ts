import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve as resolvePath } from "node:path"
import { Effect, Layer, Schema } from "effect"
import { isWithin, isWorkspacePath, normalizePath } from "../../core/paths.ts"
import { FileAccessFailed } from "../../services/errors.ts"
import { accessFile, moveFile } from "../../services/file-access.ts"
import { Entropy, FileStore, TempFolder, type EntryType } from "../../services/ports.ts"

const isMissing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }))

const typeOf = (entry: { isFile: () => boolean; isDirectory: () => boolean }): EntryType =>
  entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other"

const TEMP_PREFIX = "swarm-review-"

export const nodeFileStoreLayer = (root: string): Layer.Layer<FileStore | Entropy | TempFolder> => {
  const temp = normalizePath(tmpdir())
  const allowed = (path: string): boolean => isWorkspacePath(path) || (path !== temp && isWithin(path, temp))
  const resolve = (path: string): string => resolvePath(root, path)

  const attempt = <A>(path: string, run: (absolute: string) => Promise<A>): Effect.Effect<A, FileAccessFailed> =>
    accessFile(path, () => run(resolve(path)), allowed)

  return Layer.mergeAll(
    Layer.succeed(FileStore, {
      read: (path) => attempt(path, (absolute) => readFile(absolute)),
      write: (path, data) =>
        attempt(path, async (absolute) => {
          await mkdir(dirname(absolute), { recursive: true })
          await writeFile(absolute, data)
        }),
      list: (path) =>
        attempt(path, async (absolute) => {
          try {
            const entries = await readdir(absolute, { withFileTypes: true })

            return entries.map((entry) => ({ name: entry.name, type: typeOf(entry) }))
          } catch (error) {
            if (isMissing(error)) {
              return []
            }

            throw error
          }
        }),
      exists: (path) =>
        attempt(path, (absolute) =>
          stat(absolute).then(
            () => true,
            (cause: unknown) => {
              if (isMissing(cause)) {
                return false
              }

              throw cause
            }
          )
        ),
      makeDirectory: (path) =>
        attempt(path, async (absolute) => {
          await mkdir(absolute, { recursive: true })
        }),
      rename: (from, to) => moveFile(from, to, () => rename(resolve(from), resolve(to)), allowed),
      remove: (path) => attempt(path, (absolute) => rm(absolute, { recursive: true, force: true })),
      trash: (path) => Effect.fail(new FileAccessFailed({ path, detail: "ごみ箱には移せません" }))
    }),
    Layer.succeed(TempFolder, {
      make: accessFile(
        temp,
        () => mkdtemp(join(tmpdir(), TEMP_PREFIX)),
        () => true
      ).pipe(Effect.map((path) => normalizePath(path)))
    }),
    Layer.succeed(Entropy, { bytes: (count) => Effect.sync(() => [...randomBytes(count)]) })
  )
}
