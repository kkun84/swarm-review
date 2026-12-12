import { Cause, Exit, Option } from "effect"
import type { ManagedRuntime } from "effect"
import { readSnapshot } from "../../../services/history.ts"
import { errorMessage } from "../notifier.ts"
import { inFolder } from "../workspace.ts"
import type { ReadSnapshot } from "./snapshot-documents.ts"

export const snapshotReader =
  (runtime: ManagedRuntime.ManagedRuntime<never, never>): ReadSnapshot =>
  async (ref) => {
    const exit = await runtime.runPromiseExit(inFolder(ref.folder)(readSnapshot(ref.directory, ref.uri, ref.encoding)))

    if (Exit.isSuccess(exit)) {
      return exit.value
    }

    const failure = Cause.findErrorOption(exit.cause)
    throw new Error(Option.isSome(failure) ? errorMessage(failure.value) : Cause.pretty(exit.cause))
  }
