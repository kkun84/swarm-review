import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { loadConfig } from "@mizchi/mutator"
import { parseCli, resolveValues } from "../node_modules/@mizchi/mutator/dist/options.js"
import { listMutants } from "../node_modules/@mizchi/mutator/dist/run.js"
import { Schema } from "effect"
import { resolveConfig } from "vitest/node"
import {
  isEnvironmentFile,
  isSettingFile,
  missingFrom,
  MutationReport,
  type MutatorCounts,
  parseOptions,
  pendingKeys,
  type Recheck,
  recheckTargets,
  reviewBaselineFailure,
  reviewDroppedMutants,
  reviewDroppedSources,
  reviewDroppedTests,
  reviewFindings,
  reviewNotRun,
  reviewRunLimits,
  reviewTrackedMutator,
  reviewUnselected,
  reviewSettingChanges,
  reviewSkippedTests,
  reviewUnreadableReport,
  MUTATOR_CONFIG_FILES,
  snapshotDeps,
  snapshotRows,
  summarize,
  touchedTests,
  unselectedCandidates
} from "./mutation-report.ts"

const root = resolve(import.meta.dirname, "..")
const reportPath = ".mutator/report/mutation.json"
const mutatorCli = (directory: string): string => join(directory, "node_modules/@mizchi/mutator/dist/cli.js")
const vitestCli = (directory: string): string => join(directory, "node_modules/vitest/vitest.mjs")
const BASE_CONFIG_DIR = ".mutation-base-config"

class Interrupted extends Error {}

const SIGNAL_EXITS: ReadonlySet<number> = new Set([129, 130, 143])

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    process.exitCode = 130
  })
}

interface Result {
  readonly ok: boolean
  readonly output: string
}

const run = (command: string, args: ReadonlyArray<string>, cwd: string): Result => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GITHUB_ACTIONS: "" },
    shell: command === "pnpm" && process.platform === "win32"
  })
  if (result.signal !== null || (result.status !== null && SIGNAL_EXITS.has(result.status))) {
    throw new Interrupted(result.signal ?? String(result.status))
  }
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}` }
}

const git = (...args: ReadonlyArray<string>): Result => run("git", args, root)

const pnpm = (args: ReadonlyArray<string>, cwd: string): Result => {
  const execPath = process.env["npm_execpath"]
  return execPath !== undefined && /\.[cm]?js$/u.test(execPath) ? run(process.execPath, [execPath, ...args], cwd) : run("pnpm", args, cwd)
}

const tail = (output: string): string => output.trimEnd().split("\n").slice(-20).join("\n")

const say = (line: string): void => {
  process.stdout.write(`${line}\n`)
}

const fromRoot = (file: string, directory = root): string => relative(directory, resolve(directory, file)).split(sep).join("/")

const insideRoot = (file: string): boolean => !file.startsWith("..") && !isAbsolute(file)

const VitestFiles = Schema.Struct({
  configFile: Schema.optionalKey(Schema.String),
  test: Schema.optionalKey(
    Schema.Struct({
      setupFiles: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
      globalSetup: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)]))
    })
  )
})

const vitestFiles = async (
  directory = root
): Promise<{ readonly configFile: ReadonlyArray<string>; readonly setupFiles: ReadonlyArray<string> }> => {
  const config = Schema.decodeUnknownSync(VitestFiles)(await resolveConfig({ root: directory, watch: false }))
  const pick = (files: ReadonlyArray<string>): ReadonlyArray<string> =>
    files.map((file) => fromRoot(file, directory)).filter((file) => insideRoot(file) && existsSync(join(directory, file)))
  return {
    configFile: pick(config.configFile === undefined ? [] : [config.configFile]),
    setupFiles: pick([config.test?.setupFiles ?? [], config.test?.globalSetup ?? []].flat())
  }
}

const TestList = Schema.Array(Schema.Struct({ file: Schema.String }))

class BaselineFailure extends Error {}

const collectedTests = (directory: string, temporary: string, config?: string): ReadonlyArray<string> => {
  const output = join(temporary, `tests-${config === undefined ? "now" : "base"}.json`)
  const listed = run(
    process.execPath,
    [
      vitestCli(directory),
      "list",
      "--filesOnly",
      "--root",
      root,
      ...(config === undefined ? [] : ["--config", config]),
      `--json=${output}`
    ],
    directory
  )
  if (!listed.ok) {
    say(tail(listed.output))
    throw new BaselineFailure(
      `${config === undefined ? "今" : "分岐点"}のVitestの設定で、テストファイルを集められませんでした（上の出力）。`
    )
  }
  return Schema.decodeUnknownSync(TestList)(JSON.parse(readFileSync(output, "utf8"))).map((entry) => fromRoot(entry.file))
}

const DEFAULT_INCLUDE = ["src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"]
const DEFAULT_EXCLUDE = ["**/node_modules/**", "**/*.d.ts", "**/*.{test,spec}.*", "**/__tests__/**"]

const mutatedSources = async (directory: string, file?: string): Promise<ReadonlyArray<string>> => {
  const config = (await loadConfig(directory, file))?.config
  return globSync([...(config?.include ?? DEFAULT_INCLUDE)], { cwd: root, exclude: [...DEFAULT_EXCLUDE, ...(config?.exclude ?? [])] })
    .map((path) => fromRoot(path))
    .toSorted()
}

interface Scope {
  readonly baseTests: ReadonlyArray<string>
  readonly baseSources: ReadonlyArray<string>
}

const loadReport = (path: string): { readonly report?: MutationReport; readonly error?: string } => {
  if (!existsSync(path)) {
    return {}
  }
  try {
    return { report: Schema.decodeUnknownSync(MutationReport)(JSON.parse(readFileSync(path, "utf8"))) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

const buildBaseline = async (base: string, worktree: string, temporary: string, setupFiles: ReadonlyArray<string>): Promise<Scope> => {
  const added = git("worktree", "add", "--detach", worktree, base)
  if (!added.ok) {
    say(tail(added.output))
    throw new BaselineFailure(`基準のコミット${base}を一時ディレクトリに取り出せませんでした。上のgitの出力を確かめてください。`)
  }
  const baseConfigs = readdirSync(worktree).filter((file) => /^(?:vitest|mutator)\.config\./u.test(file))
  mkdirSync(join(worktree, BASE_CONFIG_DIR))
  for (const name of baseConfigs) {
    copyFileSync(join(worktree, name), join(worktree, BASE_CONFIG_DIR, name))
  }
  for (const name of readdirSync(worktree).filter((file) => isEnvironmentFile(file))) {
    rmSync(join(worktree, name))
  }
  for (const name of readdirSync(root).filter((file) => isEnvironmentFile(file))) {
    copyFileSync(join(root, name), join(worktree, name))
  }
  for (const file of setupFiles) {
    mkdirSync(dirname(join(worktree, file)), { recursive: true })
    copyFileSync(join(root, file), join(worktree, file))
  }
  const installed = pnpm(["install", "--frozen-lockfile", "--offline", "--ignore-scripts"], worktree)
  if (!installed.ok) {
    say(tail(installed.output))
    throw new BaselineFailure(
      `基準のコミット${base}に、今の依存を入れられませんでした。今の作業ツリーでpnpm installを実行してから、もう一度実行してください。`
    )
  }
  const baseVitest = baseConfigs.find((name) => name.startsWith("vitest.")) ?? "vitest.config.mjs"
  if (!baseConfigs.includes(baseVitest)) {
    writeFileSync(join(worktree, BASE_CONFIG_DIR, baseVitest), "export default {}\n")
  }
  const baseMutator = MUTATOR_CONFIG_FILES.find((name) => baseConfigs.includes(name)) ?? "mutator.config.json"
  const baseMutatorConfig = join(worktree, BASE_CONFIG_DIR, baseMutator)
  if (!baseConfigs.includes(baseMutator)) {
    writeFileSync(baseMutatorConfig, "{}\n")
  }
  const scope = {
    baseTests: collectedTests(worktree, temporary, join(worktree, BASE_CONFIG_DIR, baseVitest)),
    baseSources: await mutatedSources(worktree, baseMutatorConfig)
  }
  say(`基準のコミット${base}で、ミューテーションテストを全件実行します。`)
  const started = performance.now()
  const full = run(process.execPath, [mutatorCli(worktree), "--reporter", "json"], worktree)
  if (!full.ok) {
    say(tail(full.output))
    throw new BaselineFailure(
      `基準のコミット${base}のテストが、今の依存と設定では通りませんでした（上の出力）。多くは、依存の更新でテストが壊れたときに起きます。今の作業ツリーでpnpm testが通るように直してください。今のテストが通るのに起きるときは、基準のテストが今の依存や設定（setupFilesなど）に合っていません。依存や設定の変更と、それに合わせたテストの直しを分け、新旧どちらでも通る直しを先にmainに入れてください。`
    )
  }
  const baseReport = loadReport(join(worktree, reportPath))
  if (baseReport.report === undefined) {
    throw new BaselineFailure(`基準のコミット${base}の全件の結果を読めませんでした。${baseReport.error ?? "レポートがありません。"}`)
  }
  const pending = pendingKeys(baseReport.report)
  if (pending.length > 0) {
    throw new BaselineFailure(
      `基準のコミット${base}の全件の実行で、実行しなかったミュータントが${pending.length}件ありました（${pending.slice(0, 5).join("、")}）。全件が途中で打ち切られています。`
    )
  }
  say(`基準の結果ができました（${Math.round((performance.now() - started) / 1000)}秒）。変更を入れた作業ツリーで、差分を実行します。`)
  return scope
}

const runOnly = (
  directory: string,
  keys: ReadonlyArray<string>,
  reportDir: string
): { readonly report?: MutationReport; readonly error?: string } => {
  const result = run(
    process.execPath,
    [mutatorCli(directory), ...keys.flatMap((key) => ["--only", key]), "--kill-matrix", "--reporter", "json", "--report-dir", reportDir],
    directory
  )
  const loaded = loadReport(join(reportDir, "mutation.json"))
  if (!result.ok || loaded.report === undefined) {
    say(tail(result.output))
    return loaded.error === undefined ? {} : { error: loaded.error }
  }
  return loaded
}

const listKeys = async (directory: string): Promise<ReadonlyArray<{ readonly key: string; readonly file: string }>> => {
  const resolved = await resolveValues(parseCli([]), directory)
  const real = realpathSync.native(directory)
  return (await listMutants({ ...resolved.run, root: resolved.root }))
    .filter((mutant) => mutant.ignored === undefined)
    .map((mutant) => ({ key: mutant.key, file: fromRoot(mutant.file, real) }))
}

type Settings = ReadonlyMap<string, string | undefined>

const readIfExists = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf8") : undefined)

const restoreSettings = (directory: string, settings: Settings): void => {
  for (const [file, content] of settings) {
    const path = join(directory, file)
    if (content === undefined) {
      rmSync(path, { force: true })
    } else {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
  }
}

interface Original {
  readonly candidates: ReadonlyArray<{ readonly key: string; readonly file: string }>
  readonly report: MutationReport
  readonly settings: Settings
}

const measureOriginal = async (
  base: string,
  worktree: string,
  temporary: string,
  setupFiles: ReadonlyArray<string>
): Promise<Original | undefined> => {
  const atBase = (file: string): string | undefined => {
    const shown = git("show", `${base}:${file}`)
    return shown.ok ? shown.output : undefined
  }
  const names = [
    ...readdirSync(root).filter((file) => isSettingFile(file)),
    ...git("ls-tree", "--name-only", base)
      .output.split("\n")
      .filter((file) => isSettingFile(file)),
    ...setupFiles
  ]
  const settings = new Map([...new Set(names)].map((file) => [file, atBase(file)] as const))
  restoreSettings(worktree, settings)
  for (const file of (await vitestFiles(worktree)).setupFiles) {
    if (!settings.has(file)) {
      settings.set(file, atBase(file))
    }
  }
  if ([...settings].every(([file, content]) => readIfExists(join(root, file)) === content)) {
    return undefined
  }
  const baseReport = loadReport(join(temporary, "base-report.json")).report
  if (baseReport === undefined) {
    throw new BaselineFailure("基準の全件の結果を読めませんでした。")
  }
  const statuses = new Map(
    Object.values(baseReport.files).flatMap((entry) => entry.mutants.map((mutant) => [mutant.id, mutant.status] as const))
  )
  rmSync(join(worktree, ".mutator"), { recursive: true, force: true })
  const candidates = (await listKeys(worktree)).filter((mutant) => statuses.get(mutant.key) !== "Killed")
  if (candidates.length === 0) {
    return { candidates, report: { schemaVersion: "2", comparison: "available", findings: [], files: {} }, settings }
  }
  say(
    `テストかmutatorの設定が分岐点と違うので、今の設定の基準でKilledでないミュータント${candidates.length}件を、基準のコミットで分岐点の設定のまま実行します。`
  )
  const loaded = runOnly(
    worktree,
    candidates.map((mutant) => mutant.key),
    join(temporary, "original")
  )
  if (loaded.report === undefined) {
    throw new BaselineFailure(`基準のコミットのミュータントを、分岐点の設定のまま実行できませんでした（上の出力）。${loaded.error ?? ""}`)
  }
  return { candidates, report: loaded.report, settings }
}

const recheckNow = async (keys: ReadonlyArray<string>, temporary: string, settings: Settings): Promise<Recheck> => {
  const directory = join(temporary, "now")
  const files = git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .output.split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)) && statSync(join(root, file)).isFile())
  for (const file of files) {
    mkdirSync(dirname(join(directory, file)), { recursive: true })
    copyFileSync(join(root, file), join(directory, file))
  }
  restoreSettings(directory, settings)
  say(`設定で比べる対象から外れたミュータント${keys.length}件を、今の作業ツリーの写しで、分岐点の設定のまま実行し直します。`)
  const installed = pnpm(["install", "--frozen-lockfile", "--offline", "--ignore-scripts"], directory)
  if (!installed.ok) {
    say(tail(installed.output))
    return { listed: new Set(keys) }
  }
  let listed: ReadonlySet<string>
  try {
    listed = new Set((await listKeys(directory)).map((mutant) => mutant.key))
  } catch (error) {
    say(error instanceof Error ? error.message : String(error))
    return { listed: new Set(keys) }
  }
  const existing = keys.filter((key) => listed.has(key))
  if (existing.length === 0) {
    return { listed }
  }
  const loaded = runOnly(directory, existing, join(temporary, "now-report"))
  return loaded.report === undefined ? { listed } : { listed, report: loaded.report }
}

const adoptBaseline = (worktree: string, temporary: string): void => {
  for (const [from, to] of [
    [".mutator/report/mutation.json", "base-report.json"],
    [".mutator/snapshot.json", "base-snapshot.json"]
  ] as const) {
    if (existsSync(join(worktree, from))) {
      copyFileSync(join(worktree, from), join(temporary, to))
    }
  }
  const target = join(root, ".mutator")
  rmSync(target, { recursive: true, force: true })
  mkdirSync(join(target, "scopes"), { recursive: true })
  const source = join(worktree, ".mutator")
  const scopes = existsSync(join(source, "scopes")) ? readdirSync(join(source, "scopes")).filter((file) => file.endsWith(".json")) : []
  for (const name of scopes) {
    copyFileSync(join(source, "scopes", name), join(target, "scopes", name))
  }
  if (existsSync(join(source, "snapshot.json"))) {
    copyFileSync(join(source, "snapshot.json"), join(target, "snapshot.json"))
  }
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"))

const unreadable = (path: string, detail: string): ReadonlyArray<string> => [reviewUnreadableReport(path, detail)]

const SNAPSHOTS = "基準か今の.mutator/snapshot.json"

const checkUnselected = (current: MutationReport, temporary: string, touched: (test: string) => boolean): ReadonlyArray<string> => {
  const baseReport = loadReport(join(temporary, "base-report.json"))
  if (baseReport.report === undefined) {
    return unreadable("基準のレポート", baseReport.error ?? "ありません。")
  }
  let keys: ReadonlyArray<string>
  try {
    keys = unselectedCandidates(
      baseReport.report,
      current,
      snapshotRows(readJson(join(temporary, "base-snapshot.json"))),
      snapshotRows(readJson(join(root, ".mutator/snapshot.json"))),
      touched
    )
  } catch (error) {
    return unreadable(SNAPSHOTS, error instanceof Error ? error.message : String(error))
  }
  if (keys.length === 0) {
    return []
  }
  say(`差分の実行で選ばれなかったミュータント${keys.length}件を、実行し直します。`)
  const held = join(temporary, "held-mutator")
  const directory = join(temporary, "unselected")
  cpSync(join(root, ".mutator"), held, { recursive: true })
  try {
    rmSync(join(root, ".mutator"), { recursive: true, force: true })
    const loaded = runOnly(root, keys, directory)
    if (loaded.report === undefined) {
      return unreadable("実行し直しのレポート", loaded.error ?? "実行し直しに失敗しました。")
    }
    return reviewUnselected(baseReport.report, keys, loaded.report)
  } finally {
    rmSync(join(root, ".mutator"), { recursive: true, force: true })
    cpSync(held, join(root, ".mutator"), { recursive: true })
  }
}

const readTouched = (
  temporary: string,
  current: MutationReport | undefined,
  changedFiles: ReadonlyArray<string>
): ((test: string) => boolean) | string => {
  try {
    return touchedTests(current, changedFiles, [
      snapshotDeps(readJson(join(temporary, "base-snapshot.json"))),
      snapshotDeps(readJson(join(root, ".mutator/snapshot.json")))
    ])
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

interface Outcome {
  readonly lines: ReadonlyArray<string>
  readonly counts?: MutatorCounts
}

const judge = async (
  base: string,
  scope: Scope,
  temporary: string,
  setupFiles: ReadonlyArray<string>,
  original: Original | undefined
): Promise<Outcome> => {
  const diff = run(
    process.execPath,
    [mutatorCli(root), "--since", base, "--include-test-changes", "--kill-matrix", "--reporter", "text", "--reporter", "json"],
    root
  )
  process.stdout.write(diff.output)
  if (!diff.ok) {
    return {
      lines: [
        "::error title=ミューテーションテストが失敗した::変更を入れた作業ツリーで、mutatorが失敗しました。上の出力を確かめてください。"
      ]
    }
  }
  const droppedTests = reviewDroppedTests(
    missingFrom(scope.baseTests, collectedTests(root, temporary)).filter((file) => existsSync(join(root, file)))
  )
  const droppedFiles = missingFrom(scope.baseSources, await mutatedSources(root))
  const droppedSources = reviewDroppedSources(droppedFiles)
  const changed = [
    ...git("diff", "--no-renames", "--name-only", base).output.split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").output.split("\n")
  ].filter((file) => file !== "")
  const loaded = loadReport(join(root, reportPath))
  const review =
    loaded.error === undefined ? reviewFindings(loaded.report, reportPath) : { lines: [reviewUnreadableReport(reportPath, loaded.error)] }
  const touched = readTouched(temporary, loaded.report, changed)
  const unselected =
    loaded.report === undefined
      ? []
      : typeof touched === "string"
        ? unreadable(SNAPSHOTS, touched)
        : checkUnselected(loaded.report, temporary, touched)
  const removedFiles = new Set(droppedFiles)
  let droppedMutants: ReadonlyArray<string> = []
  if (original !== undefined && typeof touched !== "string") {
    const candidates = original.candidates.filter((mutant) => !removedFiles.has(mutant.file)).map((mutant) => mutant.key)
    const targets = recheckTargets(original.report, candidates, touched)
    const recheck = targets.length === 0 ? undefined : await recheckNow(targets, temporary, original.settings)
    droppedMutants = reviewDroppedMutants(original.report, candidates, touched, recheck)
  }
  return {
    lines: [
      ...reviewSettingChanges(changed, setupFiles),
      ...reviewSkippedTests(diff.output),
      ...droppedTests,
      ...droppedSources,
      ...droppedMutants,
      ...reviewNotRun(diff.output),
      ...unselected,
      ...review.lines
    ],
    ...(review.counts === undefined ? {} : { counts: review.counts })
  }
}

const LockInfo = Schema.Struct({ pid: Schema.Finite, temporary: Schema.optionalKey(Schema.String) })

type LockInfo = typeof LockInfo.Type

const createLock = (path: string, info: LockInfo): boolean => {
  const draft = `${path}.${process.pid}.tmp`
  writeFileSync(draft, JSON.stringify(info))
  try {
    linkSync(draft, path)
    return true
  } catch {
    return false
  } finally {
    rmSync(draft, { force: true })
  }
}

const updateLock = (path: string, info: LockInfo): void => {
  const draft = `${path}.${process.pid}.tmp`
  writeFileSync(draft, JSON.stringify(info))
  renameSync(draft, path)
}

const readLock = (path: string): LockInfo | undefined => {
  try {
    return Schema.decodeUnknownSync(LockInfo)(JSON.parse(readFileSync(path, "utf8")))
  } catch {
    return undefined
  }
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

const removeLeftovers = (temporary: string | undefined): void => {
  if (temporary === undefined || !isAbsolute(temporary) || !/^mutation-base-[^/\\]+$/u.test(basename(temporary))) {
    return
  }
  git("worktree", "remove", "--force", join(temporary, "base"))
  rmSync(temporary, { recursive: true, force: true })
  git("worktree", "prune")
}

interface Lock {
  readonly path: string
  readonly held: boolean
}

const acquireLock = (): Lock => {
  const path = resolve(root, git("rev-parse", "--git-path", "mutation-diff.lock").output.trim())
  if (createLock(path, { pid: process.pid })) {
    return { path, held: true }
  }
  const reclaim = `${path}.reclaim`
  try {
    mkdirSync(reclaim)
  } catch {
    return { path: reclaim, held: false }
  }
  try {
    const info = readLock(path)
    if (existsSync(path) && (info === undefined || isAlive(info.pid))) {
      return { path, held: false }
    }
    removeLeftovers(info?.temporary)
    rmSync(path, { force: true })
  } finally {
    rmSync(reclaim, { recursive: true, force: true })
  }
  return { path, held: createLock(path, { pid: process.pid }) }
}

const withBaseline = async (ref: string, lock: string): Promise<Outcome> => {
  const tracked = reviewTrackedMutator(
    git("ls-files", "--", ".mutator")
      .output.split("\n")
      .filter((file) => file !== "")
  )
  if (tracked.length > 0) {
    return { lines: tracked }
  }
  const config = await loadConfig(root)
  const limits = reviewRunLimits(config?.config, config === undefined ? "mutator.config.*" : fromRoot(config.path))
  if (limits.length > 0) {
    return { lines: limits }
  }
  const mergeBase = git("merge-base", ref, "HEAD")
  if (!mergeBase.ok) {
    return {
      lines: [
        reviewBaselineFailure(
          `${ref}とHEADの分岐点が見つかりませんでした。浅いcloneなら、履歴を取得してください（git fetch --unshallow）。`
        )
      ]
    }
  }
  const base = mergeBase.output.trim()
  git("worktree", "prune")
  const temporary = mkdtempSync(join(tmpdir(), "mutation-base-"))
  updateLock(lock, { pid: process.pid, temporary })
  const worktree = join(temporary, "base")
  try {
    const { configFile, setupFiles } = await vitestFiles()
    let scope: Scope
    let original: Original | undefined
    try {
      scope = await buildBaseline(base, worktree, temporary, [...configFile, ...setupFiles])
      adoptBaseline(worktree, temporary)
      original = await measureOriginal(base, worktree, temporary, setupFiles)
    } finally {
      git("worktree", "remove", "--force", worktree)
      git("worktree", "prune")
    }
    return await judge(base, scope, temporary, setupFiles, original)
  } catch (error) {
    if (!(error instanceof BaselineFailure)) {
      throw error
    }
    return { lines: [reviewBaselineFailure(error.message)] }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

const finish = (outcome: Outcome): number => {
  const summary = summarize(outcome.lines, outcome.counts)
  say([...outcome.lines, summary.line].join("\n"))
  return summary.exitCode
}

const main = async (): Promise<number> => {
  const options = parseOptions(process.argv.slice(2))
  if (typeof options === "string") {
    process.stderr.write(`${options}\n使い方: node scripts/mutation-diff.ts [基準のref] [--skip-without-base]\n`)
    return 2
  }
  if (!git("rev-parse", "--verify", "--quiet", `${options.ref}^{commit}`).ok) {
    if (options.skipWithoutBase) {
      say(`skipping mutation:diff: ${options.ref} not found`)
      return 0
    }
    say(
      reviewBaselineFailure(
        `基準のref（${options.ref}）が見つかりませんでした。CIではactions/checkoutにfetch-depth: 0を付けて、マージ先のブランチを取得してください。`
      )
    )
    return 1
  }
  const lock = acquireLock()
  if (!lock.held) {
    return finish({
      lines: [
        lock.path.endsWith(".reclaim")
          ? `::error title=ミューテーションテストが動いている::古いロックを取り直している途中の印のディレクトリ（${lock.path}）があります。別のmutation-diff.tsが取り直しているなら、終わってから、もう一度実行してください。どれも動いていないのに止まるときは、rm -r ${lock.path}でこのディレクトリを消してください。`
          : `::error title=ミューテーションテストが動いている::同じ作業ツリーで、別のmutation-diff.tsが動いています（ロック: ${lock.path}）。終わってから、もう一度実行してください。どれも動いていないのに止まるときは、rm ${lock.path}でこのロックを消してください。`
      ]
    })
  }
  try {
    return finish(await withBaseline(options.ref, lock.path))
  } finally {
    rmSync(lock.path, { force: true })
  }
}

try {
  process.exitCode = await main()
} catch (error) {
  if (!(error instanceof Interrupted)) {
    throw error
  }
  process.exitCode = 130
}
