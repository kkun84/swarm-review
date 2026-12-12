import { Effect } from "effect"
import { isWorkspacePath } from "../core/paths.ts"
import { FileAccessFailed } from "./errors.ts"

export const accessFile = <A>(path: string, run: () => PromiseLike<A>): Effect.Effect<A, FileAccessFailed> =>
  isWorkspacePath(path)
    ? Effect.tryPromise({ try: () => Promise.resolve(run()), catch: (error) => new FileAccessFailed({ path, detail: String(error) }) })
    : Effect.fail(new FileAccessFailed({ path, detail: "ワークスペースの中を指す相対パスではありません" }))

export const moveFile = (from: string, to: string, run: () => PromiseLike<void>): Effect.Effect<void, FileAccessFailed> =>
  accessFile(to, () => Promise.resolve()).pipe(Effect.andThen(accessFile(from, run)))
