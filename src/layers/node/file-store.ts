import { randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Effect, Layer } from "effect"
import { FileAccessFailed } from "../../services/errors.ts"
import { Entropy, FileStore } from "../../services/ports.ts"

/** 根からの相対パスを、OSのパスにする。 */
const resolve = (root: string, path: string): string => join(root, ...path.split("/"))

const attempt = <A>(path: string, run: () => Promise<A>): Effect.Effect<A, FileAccessFailed> =>
  Effect.tryPromise({ try: run, catch: (error) => new FileAccessFailed({ path, detail: String(error) }) })

const isMissing = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"

/** Node.jsのfsで読み書きする層。`root`はOSの絶対パス。 */
export const nodeFileStoreLayer = (root: string): Layer.Layer<FileStore | Entropy> =>
  Layer.mergeAll(
    Layer.succeed(FileStore, {
      read: (path) => attempt(path, () => readFile(resolve(root, path))).pipe(Effect.map((buffer) => new Uint8Array(buffer))),
      write: (path, data) =>
        attempt(path, async () => {
          await mkdir(dirname(resolve(root, path)), { recursive: true })
          await writeFile(resolve(root, path), data)
        }),
      list: (path) =>
        attempt(path, async () => {
          try {
            const entries = await readdir(resolve(root, path), { withFileTypes: true })
            return entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
          } catch (error) {
            if (isMissing(error)) {
              return []
            }
            throw error
          }
        }),
      exists: (path) =>
        Effect.promise(() =>
          stat(resolve(root, path)).then(
            () => true,
            () => false
          )
        ),
      rename: (from, to) => attempt(from, () => rename(resolve(root, from), resolve(root, to))),
      remove: (path) => attempt(path, () => rm(resolve(root, path), { recursive: true, force: true }))
    }),
    Layer.succeed(Entropy, { bytes: (count) => Effect.sync(() => [...randomBytes(count)]) })
  )
