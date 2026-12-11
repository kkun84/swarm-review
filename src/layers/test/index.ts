import { Context, Effect, Layer, Ref } from "effect"
import { FileAccessFailed } from "../../services/errors.ts"
import { Entropy, FileStore, Settings, type DirectoryEntry } from "../../services/ports.ts"
import { DEFAULT_HISTORY_FOLDER, type ViewerSettings } from "../../services/settings.ts"

export interface TestOptions {
  /** 最初からあるファイル。キーは根からの相対パス。文字列はUTF-8で書く。 */
  readonly files?: Readonly<Record<string, string | Uint8Array>>
  readonly settings?: Partial<ViewerSettings>
  /** 読み書きを失敗させるパス。 */
  readonly failingPaths?: ReadonlyArray<string>
}

/** 記録を読み出すためのサービス。テスト用の層だけが提供する。 */
export class TestFiles extends Context.Service<TestFiles, { readonly read: Effect.Effect<ReadonlyMap<string, Uint8Array>> }>()(
  "swarm-review/TestFiles"
) {}

const isUnder = (path: string, folder: string): boolean => folder === "" || path === folder || path.startsWith(`${folder}/`)

const encode = (value: string | Uint8Array): Uint8Array => (typeof value === "string" ? new TextEncoder().encode(value) : value)

/** 直下の項目。フォルダはファイルのパスから導く。 */
const entriesOf = (files: ReadonlyMap<string, Uint8Array>, folder: string): ReadonlyArray<DirectoryEntry> => {
  const prefix = folder === "" ? "" : `${folder}/`
  const entries = new Map<string, boolean>()
  for (const path of files.keys()) {
    if (path.startsWith(prefix)) {
      const [name = "", ...rest] = path.slice(prefix.length).split("/")
      entries.set(name, rest.length > 0)
    }
  }
  return [...entries].map(([name, directory]) => ({ name, directory }))
}

/**
 * メモリ上のファイルで動く層。乱数は0から順に増える値を返し、
 * 設定は既定値に`settings`を重ねる。
 */
export const testLayer = (options: TestOptions = {}): Layer.Layer<FileStore | Entropy | Settings | TestFiles> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const files = yield* Ref.make<ReadonlyMap<string, Uint8Array>>(
        new Map(Object.entries(options.files ?? {}).map(([path, content]) => [path, encode(content)]))
      )
      const counter = yield* Ref.make(0)
      const guard = (path: string): Effect.Effect<void, FileAccessFailed> =>
        (options.failingPaths ?? []).includes(path) ? Effect.fail(new FileAccessFailed({ path, detail: "test" })) : Effect.void

      return Layer.mergeAll(
        Layer.succeed(FileStore, {
          read: (path) =>
            guard(path).pipe(
              Effect.andThen(Ref.get(files)),
              Effect.flatMap((current) => {
                const content = current.get(path)
                return content === undefined ? Effect.fail(new FileAccessFailed({ path, detail: "not found" })) : Effect.succeed(content)
              })
            ),
          write: (path, data) => guard(path).pipe(Effect.andThen(Ref.update(files, (current) => new Map(current).set(path, data)))),
          list: (path) =>
            guard(path).pipe(
              Effect.andThen(Ref.get(files)),
              Effect.map((current) => entriesOf(current, path))
            ),
          exists: (path) => Ref.get(files).pipe(Effect.map((current) => [...current.keys()].some((file) => isUnder(file, path)))),
          rename: (from, to) =>
            guard(from).pipe(
              Effect.andThen(Ref.get(files)),
              Effect.flatMap((current) => {
                const content = current.get(from)
                if (content === undefined) {
                  return Effect.fail(new FileAccessFailed({ path: from, detail: "not found" }))
                }
                const next = new Map(current)
                next.delete(from)
                return Ref.set(files, next.set(to, content))
              })
            ),
          remove: (path) =>
            guard(path).pipe(Effect.andThen(Ref.update(files, (current) => new Map([...current].filter(([file]) => !isUnder(file, path))))))
        }),
        Layer.succeed(Entropy, {
          bytes: (count) =>
            Ref.getAndUpdate(counter, (value) => value + count).pipe(
              Effect.map((start) => Array.from({ length: count }, (_, at) => (start + at) % 256))
            )
        }),
        Layer.succeed(Settings, { read: Effect.succeed({ historyFolder: DEFAULT_HISTORY_FOLDER, ...options.settings }) }),
        Layer.succeed(TestFiles, { read: Ref.get(files) })
      )
    })
  )
