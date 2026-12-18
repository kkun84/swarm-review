import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { setTimeout as delay } from "node:timers/promises"
import { dirname, join, resolve as resolvePath } from "node:path"
import { Effect, Layer, Schema } from "effect"
import { isWithin, isWorkspacePath, normalizePath } from "../../core/paths.ts"
import { FileAccessFailed } from "../../services/errors.ts"
import { accessFile } from "../../services/file-access.ts"
import { Entropy, FileStore, TempFolder, type EntryType } from "../../services/ports.ts"

const isMissing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }))
const isHeld = Schema.is(Schema.Struct({ code: Schema.Literals(["EPERM", "EACCES", "EBUSY"]) }))

const typeOf = (entry: { isFile: () => boolean; isDirectory: () => boolean }): EntryType =>
  entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other"

const TEMP_PREFIX = "reviewdesk-"
const TEMP_SUFFIX_BYTES = 6

const createTurns = (): ((key: string, run: () => Promise<void>) => Promise<void>) => {
  const tails = new Map<string, Promise<null>>()

  return (key, run) => {
    const turn = (tails.get(key) ?? Promise.resolve()).then(run)

    const tail = turn.then(
      () => null,
      () => null
    )

    tails.set(key, tail)
    void tail.finally(() => {
      if (tails.get(key) === tail) {
        tails.delete(key)
      }
    })

    return turn
  }
}

const RENAME_ATTEMPTS = 20
const RENAME_RETRY_MS = 10

const renameOver = async (from: string, to: string, attempt = 1): Promise<void> => {
  try {
    await rename(from, to)
  } catch (error) {
    if (attempt >= RENAME_ATTEMPTS || !isHeld(error)) {
      throw error
    }

    await delay(RENAME_RETRY_MS * attempt)
    await renameOver(from, to, attempt + 1)
  }
}

const replaceFile = async (absolute: string, data: Uint8Array): Promise<void> => {
  const temporary = `${absolute}.${randomBytes(TEMP_SUFFIX_BYTES).toString("hex")}.tmp`
  await mkdir(dirname(absolute), { recursive: true })
  await writeFile(temporary, data)

  try {
    await renameOver(temporary, absolute)
  } catch (error) {
    await rm(temporary, { force: true })

    throw error
  }
}

export const nodeFileStoreLayer = (root: string): Layer.Layer<FileStore | Entropy | TempFolder> => {
  const temp = normalizePath(tmpdir())
  const allowed = (path: string): boolean => isWorkspacePath(path) || (path !== temp && isWithin(path, temp))
  const resolve = (path: string): string => resolvePath(root, path)
  const inTurn = createTurns()

  const attempt = <A>(path: string, run: (absolute: string) => Promise<A>): Effect.Effect<A, FileAccessFailed> =>
    accessFile(path, () => run(resolve(path)), allowed)

  return Layer.mergeAll(
    Layer.succeed(FileStore, {
      locate: resolve,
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
      replace: (path, data) => attempt(path, (absolute) => inTurn(absolute, () => replaceFile(absolute, data))),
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
