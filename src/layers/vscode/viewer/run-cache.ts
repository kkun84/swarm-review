import type { RunEntry } from "../../../services/history.ts"
import type { ReviewRun } from "../../../core/review-run.ts"

/**
 * 最後に読んだ履歴。ツリーとコメントが同じ読み込み結果を使うために持つ。
 * 中身はいつでもファイルから作り直せる。
 */
export class RunCache {
  private entries: ReadonlyArray<RunEntry> = []
  private readonly listeners = new Set<() => void>()

  get all(): ReadonlyArray<RunEntry> {
    return this.entries
  }

  set(entries: ReadonlyArray<RunEntry>): void {
    this.entries = entries
    for (const listener of this.listeners) listener()
  }

  run(directory: string): ReviewRun | undefined {
    const entry = this.entries.find((candidate) => candidate.directory === directory)
    return entry?.status === "complete" ? entry.run : undefined
  }

  onDidChange(listener: () => void): { dispose: () => void } {
    this.listeners.add(listener)
    return {
      dispose: () => {
        this.listeners.delete(listener)
      }
    }
  }
}
