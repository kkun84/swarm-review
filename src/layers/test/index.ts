import { Context, Effect, Layer, Ref } from "effect"
import { isWorkspacePath } from "../../core/paths.ts"
import { FileAccessFailed } from "../../services/errors.ts"
import { Entropy, FileStore, Settings, TempFolder, type DirectoryEntry, type EntryType } from "../../services/ports.ts"
import { DEFAULT_HISTORY_FOLDER, type ViewerSettings } from "../../services/settings.ts"

export interface TestOptions {
  readonly files?: Readonly<Record<string, string | Uint8Array>>
  readonly others?: ReadonlyArray<string>
  readonly settings?: Partial<ViewerSettings>
  readonly failingPaths?: ReadonlyArray<string>
  readonly trashUnavailable?: boolean
  readonly entropy?: ReadonlyArray<number>
}

interface TestState {
  readonly files: ReadonlyMap<string, Uint8Array>
  readonly directories: ReadonlySet<string>
  readonly trashed: ReadonlyArray<string>
}

export class TestFiles extends Context.Service<
  TestFiles,
  { readonly read: Effect.Effect<ReadonlyMap<string, Uint8Array>>; readonly state: Effect.Effect<TestState> }
>()("swarm-review/layers/test/TestFiles") {}

const TEMP = "/tmp"

const isUnder = (path: string, folder: string): boolean => folder === "" || path === folder || path.startsWith(`${folder}/`)

const encode = (value: string | Uint8Array): Uint8Array => (value instanceof Uint8Array ? value : new TextEncoder().encode(value))

const parentsOf = (path: string): ReadonlyArray<string> => {
  const segments = path.split("/")

  return segments.slice(0, -1).map((_, at) => segments.slice(0, at + 1).join("/"))
}

const entriesOf = (state: TestState, others: ReadonlyArray<string>, folder: string): ReadonlyArray<DirectoryEntry> => {
  const prefix = folder === "" ? "" : `${folder}/`
  const entries = new Map<string, EntryType>()

  const add = (path: string, type: EntryType): void => {
    if (!path.startsWith(prefix)) return
    const [name = "", ...rest] = path.slice(prefix.length).split("/")
    entries.set(name, rest.length > 0 ? "directory" : type)
  }

  for (const path of state.files.keys()) add(path, "file")

  for (const path of state.directories) add(path, "directory")

  for (const path of others) add(path, "other")

  return [...entries].map(([name, type]) => ({ name, type }))
}

const fileStore = (state: Ref.Ref<TestState>, options: TestOptions): typeof FileStore.Service => {
  const others = options.others ?? []

  const guard = (path: string): Effect.Effect<void, FileAccessFailed> => {
    if (isWorkspacePath(path) || (path !== TEMP && isUnder(path, TEMP))) {
      return (options.failingPaths ?? []).includes(path) ? Effect.fail(new FileAccessFailed({ path, detail: "test" })) : Effect.void
    }

    return Effect.fail(new FileAccessFailed({ path, detail: "outside the workspace" }))
  }

  const update = (path: string, change: (current: TestState) => TestState): Effect.Effect<void, FileAccessFailed> =>
    guard(path).pipe(Effect.andThen(Ref.update(state, change)))

  const inspect = <A>(path: string, look: (current: TestState) => A): Effect.Effect<A, FileAccessFailed> =>
    guard(path).pipe(Effect.andThen(Ref.get(state)), Effect.map(look))

  return {
    read: (path) =>
      inspect(path, (current) => current.files.get(path)).pipe(
        Effect.filterOrFail(
          (content): content is Uint8Array => content !== undefined,
          () => new FileAccessFailed({ path, detail: "not found" })
        )
      ),
    write: (path, data) =>
      update(path, (current) => ({
        ...current,
        files: new Map(current.files).set(path, data),
        directories: new Set([...current.directories, ...parentsOf(path)])
      })),
    list: (path) => inspect(path, (current) => entriesOf(current, others, path)),
    exists: (path) =>
      inspect(
        path,
        (current) => others.includes(path) || [...current.files.keys(), ...current.directories].some((entry) => isUnder(entry, path))
      ),
    makeDirectory: (path) =>
      update(path, (current) => ({ ...current, directories: new Set([...current.directories, ...parentsOf(`${path}/x`)]) })),
    rename: (from, to) =>
      guard(to).pipe(
        Effect.andThen(inspect(from, (current) => current.files.get(from))),
        Effect.flatMap((content) =>
          content === undefined
            ? Effect.fail(new FileAccessFailed({ path: from, detail: "not found" }))
            : Ref.update(state, (current) => {
                const files = new Map(current.files)
                files.delete(from)

                return { ...current, files: files.set(to, content) }
              })
        )
      ),
    remove: (path) => update(path, (current) => without(current, path)),
    trash: (path) =>
      options.trashUnavailable === true
        ? guard(path).pipe(Effect.andThen(Effect.fail(new FileAccessFailed({ path, detail: "no trash" }))))
        : update(path, (current) => ({ ...without(current, path), trashed: [...current.trashed, path] }))
  }
}

const without = (current: TestState, path: string): TestState => ({
  ...current,
  files: new Map([...current.files].filter(([file]) => !isUnder(file, path))),
  directories: new Set([...current.directories].filter((directory) => !isUnder(directory, path)))
})

export const testLayer = (options: TestOptions = {}): Layer.Layer<FileStore | Entropy | TempFolder | Settings | TestFiles> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const state = yield* Ref.make<TestState>({
        files: new Map(Object.entries(options.files ?? {}).map(([path, content]) => [path, encode(content)])),
        directories: new Set(),
        trashed: []
      })

      const counter = yield* Ref.make(0)
      const temps = yield* Ref.make(0)

      return Layer.mergeAll(
        Layer.succeed(FileStore, fileStore(state, options)),
        Layer.succeed(TempFolder, {
          make: Ref.updateAndGet(temps, (value) => value + 1).pipe(
            Effect.map((count) => `${TEMP}/swarm-review-${count}`),
            Effect.tap((path) => Ref.update(state, (current) => ({ ...current, directories: new Set([...current.directories, path]) })))
          )
        }),
        Layer.succeed(Entropy, {
          bytes: (count) =>
            Ref.getAndUpdate(counter, (value) => value + count).pipe(
              Effect.map((start) =>
                Array.from({ length: count }, (_, at) => (options.entropy === undefined ? (start + at) % 256 : (options.entropy[at] ?? 0)))
              )
            )
        }),
        Layer.succeed(Settings, { read: Effect.succeed({ historyFolder: DEFAULT_HISTORY_FOLDER, ...options.settings }) }),
        Layer.succeed(TestFiles, { read: Ref.get(state).pipe(Effect.map((current) => current.files)), state: Ref.get(state) })
      )
    })
  )
