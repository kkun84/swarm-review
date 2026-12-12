import { randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path"
import { Effect, Layer } from "effect"
import { FileAccessFailed } from "../../services/errors.ts"
import { accessAnyFile, accessFile, moveFile } from "../../services/file-access.ts"
import { Entropy, FileStore, type EntryType } from "../../services/ports.ts"

const isMissing = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"

const typeOf = (entry: { isFile: () => boolean; isDirectory: () => boolean }): EntryType =>
  entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other"

export const nodeFileStoreLayer = (root: string): Layer.Layer<FileStore | Entropy> => {
  const resolve = (path: string): string => (isAbsolute(path) ? resolvePath(path) : join(root, ...path.split("/")))
  const attempt = <A>(path: string, run: (absolute: string) => Promise<A>): Effect.Effect<A, FileAccessFailed> =>
    accessFile(path, () => run(resolve(path)))
  const look = <A>(path: string, run: (absolute: string) => Promise<A>): Effect.Effect<A, FileAccessFailed> =>
    accessAnyFile(path, () => run(resolve(path)))
  return Layer.mergeAll(
    Layer.succeed(FileStore, {
      read: (path) => look(path, (absolute) => readFile(absolute)),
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
        look(path, (absolute) =>
          stat(absolute).then(
            () => true,
            (error: unknown) => {
              if (isMissing(error)) {
                return false
              }
              throw error
            }
          )
        ),
      makeDirectory: (path) =>
        attempt(path, async (absolute) => {
          await mkdir(absolute, { recursive: true })
        }),
      rename: (from, to) => moveFile(from, to, () => rename(resolve(from), resolve(to))),
      remove: (path) => attempt(path, (absolute) => rm(absolute, { recursive: true, force: true })),
      trash: (path) => Effect.fail(new FileAccessFailed({ path, detail: "ごみ箱には移せません" }))
    }),
    Layer.succeed(Entropy, { bytes: (count) => Effect.sync(() => [...randomBytes(count)]) })
  )
}
