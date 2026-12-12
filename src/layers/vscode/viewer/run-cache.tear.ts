import { Effect, Layer, type Context } from "effect"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { MANIFEST_FILE } from "../../../core/manifest.ts"
import { RESULTS_FILE, renderSarif } from "../../../core/review-run.ts"
import { deleteRun, listRuns, type RunEntry } from "../../../services/history.ts"
import { FileStore, Settings } from "../../../services/ports.ts"
import { testLayer } from "../../test/index.ts"
import { sampleRun } from "../../test/runs.ts"
import { RunCache } from "./run-cache.ts"

type HistoryChange = "finish" | "start" | "delete"

type ViewerAction = { readonly kind: "reload" } | { readonly kind: HistoryChange; readonly id: string }

interface ListedRun {
  readonly id: string
  readonly status: RunEntry["status"]
}

interface ViewerSnapshot {
  readonly cache: ReadonlyArray<ListedRun>
  readonly history: ReadonlyArray<ListedRun>
}

const RUN_IDS = ["20261201T000000Z-0001", "20261202T000000Z-0002"]

const CHANGES: ReadonlyArray<HistoryChange> = ["finish", "start", "delete"]

const listed = (runs: ReadonlyArray<RunEntry>): ReadonlyArray<ListedRun> => runs.map((run) => ({ id: run.id, status: run.status }))

const loadRuns = listRuns().pipe(Effect.map((runs) => [{ folder: { key: "workspace", name: "workspace" }, runs }]))

const change = (kind: HistoryChange, id: string) =>
  Effect.gen(function* () {
    const directory = `${(yield* (yield* Settings).read).historyFolder}/${id}`

    if (kind === "delete") return yield* deleteRun(directory, { trash: false })

    const store = yield* FileStore

    return yield* kind === "finish"
      ? store.write(`${directory}/${RESULTS_FILE}`, new TextEncoder().encode(renderSarif(sampleRun)))
      : store.write(`${directory}/${MANIFEST_FILE}`, new TextEncoder().encode("{}"))
  })

class Viewer {
  readonly cache = new RunCache()
  readonly scheduler = new EffectHostScheduler({ maxOpsBeforeYield: 4 })

  readonly files: Context.Context<FileStore | Settings>

  constructor(files: Context.Context<FileStore | Settings>) {
    this.files = files
  }

  act(action: ViewerAction): Promise<void> {
    const refresh = labelTask("refresh", this.cache.reload(loadRuns))

    const effect =
      action.kind === "reload"
        ? refresh
        : Effect.all([refresh, labelTask("watcher", Effect.andThen(change(action.kind, action.id), this.cache.reload(loadRuns)))], {
            concurrency: "unbounded",
            discard: true
          })

    return this.scheduler.run(Effect.provide(effect, this.files))
  }

  async observe(): Promise<ViewerSnapshot> {
    const history = await Effect.runPromise(Effect.provide(listRuns(), this.files))

    return { cache: listed(this.cache.all.flatMap((group) => group.runs)), history: listed(history) }
  }
}

const viewer = host<Viewer, ViewerAction, void, ViewerSnapshot>({
  open: async () => new Viewer(await Effect.runPromise(Effect.scoped(Layer.build(testLayer())))),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.scheduler
})

export default test<ViewerAction, undefined, { readonly viewer: typeof viewer }>({
  id: "run-cache-reload",
  description: "手で再読み込みしている間に履歴が変わり、監視からも再読み込みが走っても、終わった後の一覧は履歴フォルダの中身と一致する",
  maxSteps: 8,
  hosts: { viewer },
  choices: () => [
    choice<ViewerAction>({ kind: "reload" }),
    ...RUN_IDS.flatMap((id) => CHANGES.map((kind) => choice<ViewerAction>({ kind, id })))
  ],
  act: (w, action) => {
    w.hosts.viewer.send(action)
  },
  check: (w) => {
    expect(w.snapshots.viewer.cache, "cache-matches-history").toEqual(w.snapshots.viewer.history)
  }
})
