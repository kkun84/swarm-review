import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Option } from "effect"
import { accessFile, moveFile } from "./file-access.ts"
import { FileAccessFailed } from "./errors.ts"

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

describe("accessFile", () => {
  it.effect("ワークスペースの中なら実行し、結果を返す", () =>
    Effect.gen(function* () {
      expect(yield* accessFile("a/b.c", () => Promise.resolve(1))).toBe(1)
      expect(yield* accessFile("", () => Promise.resolve(2))).toBe(2)
    })
  )

  it.effect("ワークスペースの外を指すパスは、実行せずに拒む", () =>
    Effect.gen(function* () {
      const calls: Array<string> = []

      const exits = yield* Effect.forEach(["../x", "/abs", "a/./b"], (path) =>
        Effect.exit(
          accessFile(path, () => {
            calls.push(path)

            return Promise.resolve(0)
          })
        )
      )

      expect(exits.map((exit) => failureOf(exit))).toMatchObject([
        new FileAccessFailed({ path: "../x", detail: "ワークスペースの中を指す相対パスではありません" }),
        { path: "/abs" },
        { path: "a/./b" }
      ])
      expect(calls).toStrictEqual([])
    })
  )

  it.effect("失敗は、パスと理由を持つ型付きのエラーにする", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(accessFile("a.c", () => Promise.reject(new Error("EACCES"))))
      expect(failureOf(exit)).toStrictEqual(new FileAccessFailed({ path: "a.c", detail: "Error: EACCES" }))
    })
  )
})

describe("moveFile", () => {
  it.effect("移す先がワークスペースの外なら、移さずに拒む", () =>
    Effect.gen(function* () {
      const moved: Array<string> = []

      const exit = yield* Effect.exit(
        moveFile("a.c", "../b.c", () => {
          moved.push("a.c")

          return Promise.resolve()
        })
      )

      expect(failureOf(exit)).toBeInstanceOf(FileAccessFailed)
      expect(failureOf(exit)).toMatchObject({ path: "../b.c" })
      expect(moved).toStrictEqual([])
      yield* moveFile("a.c", "b.c", () => {
        moved.push("a.c")

        return Promise.resolve()
      })
      expect(moved).toStrictEqual(["a.c"])
    })
  )
})
