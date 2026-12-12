import { Effect } from "effect"
import type { ReviewRun } from "../../../core/review-run.ts"
import type { RunEntry } from "../../../services/history.ts"
import type { FolderRef } from "../workspace.ts"

export interface FolderRuns {
  readonly folder: FolderRef
  readonly runs: ReadonlyArray<RunEntry>
}

export interface Subscription {
  readonly dispose: () => void
}

export class RunCache {
  private groups: ReadonlyArray<FolderRuns> = []
  private generation = 0
  private readonly listeners = new Set<() => void>()

  get all(): ReadonlyArray<FolderRuns> {
    return this.groups
  }

  reload<E, R>(load: Effect.Effect<ReadonlyArray<FolderRuns>, E, R>): Effect.Effect<void, E, R> {
    return Effect.suspend(() => {
      this.generation += 1
      const generation = this.generation

      return load.pipe(
        Effect.flatMap((groups) =>
          Effect.sync(() => {
            this.apply(generation, groups)
          })
        )
      )
    })
  }

  run(folder: string, directory: string): ReviewRun | undefined {
    const entry = this.groups.find((group) => group.folder.key === folder)?.runs.find((candidate) => candidate.directory === directory)

    return entry?.status === "complete" ? entry.run : undefined
  }

  onDidChange(listener: () => void): Subscription {
    this.listeners.add(listener)

    return {
      dispose: () => {
        this.listeners.delete(listener)
      }
    }
  }

  private apply(generation: number, groups: ReadonlyArray<FolderRuns>): void {
    if (generation !== this.generation) {
      return
    }

    this.groups = groups

    for (const listener of this.listeners) listener()
  }
}
