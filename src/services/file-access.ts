import { Effect } from "effect"
import { isWorkspacePath } from "../core/paths.ts"
import { FileAccessFailed } from "./errors.ts"

export const accessAnyFile = <A>(path: string, run: () => PromiseLike<A>): Effect.Effect<A, FileAccessFailed> =>
  Effect.tryPromise({ try: () => Promise.resolve(run()), catch: (error) => new FileAccessFailed({ path, detail: String(error) }) })

export const accessFile = <A>(path: string, run: () => PromiseLike<A>): Effect.Effect<A, FileAccessFailed> =>
  isWorkspacePath(path)
    ? accessAnyFile(path, run)
    : Effect.fail(new FileAccessFailed({ path, detail: "ワークスペースの中を指す相対パスではありません" }))

export const moveFile = (from: string, to: string, run: () => PromiseLike<void>): Effect.Effect<void, FileAccessFailed> =>
  accessFile(to, () => Promise.resolve()).pipe(Effect.andThen(accessFile(from, run)))
