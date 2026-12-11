import { Schema } from "effect"

const MutantRecord = Schema.Struct({
  id: Schema.String,
  mutatorName: Schema.String,
  replacement: Schema.String,
  location: Schema.Struct({ start: Schema.Struct({ line: Schema.Finite }) }),
  status: Schema.String,
  killedBy: Schema.Array(Schema.String)
})

type MutantRecord = typeof MutantRecord.Type

const Finding = Schema.Struct({
  kind: Schema.String,
  key: Schema.optionalKey(Schema.String),
  test: Schema.optionalKey(Schema.String),
  previousKillers: Schema.optionalKey(Schema.Array(Schema.String))
})

type Finding = typeof Finding.Type

export const MutationReport = Schema.Struct({
  schemaVersion: Schema.Literal("2"),
  comparison: Schema.Literals(["available", "unavailable"]),
  findings: Schema.Array(Finding),
  warnings: Schema.optionalKey(Schema.Array(Schema.Struct({ file: Schema.optionalKey(Schema.String), message: Schema.String }))),
  files: Schema.Record(Schema.String, Schema.Struct({ mutants: Schema.Array(MutantRecord) })),
  testChanges: Schema.optionalKey(
    Schema.Struct({ added: Schema.Array(Schema.String), changed: Schema.Array(Schema.String), removed: Schema.Array(Schema.String) })
  ),
  selectionReasons: Schema.optionalKey(Schema.Array(Schema.Struct({ key: Schema.String, tests: Schema.Array(Schema.String) })))
})

export type MutationReport = typeof MutationReport.Type

export interface MutatorCounts {
  readonly regressions: number
  readonly idle: number
  readonly gaps: number
  readonly removed: number
}

export interface Review {
  readonly lines: ReadonlyArray<string>
  readonly counts?: MutatorCounts
}

export interface Annotation {
  readonly level: "error" | "warning" | "notice"
  readonly title: string
  readonly message: string
  readonly file?: string
  readonly line?: number
}

const escapeData = (text: string): string => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")

const escapeProperty = (text: string): string => escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C")

export const formatAnnotation = (annotation: Annotation): string => {
  const properties = [
    ...(annotation.file === undefined ? [] : [`file=${escapeProperty(annotation.file)}`]),
    ...(annotation.line === undefined ? [] : [`line=${annotation.line}`]),
    `title=${escapeProperty(annotation.title)}`
  ]
  return `::${annotation.level} ${properties.join(",")}::${escapeData(annotation.message)}`
}

const fileOfTest = (test: string): string => {
  const at = test.indexOf("#")
  return at === -1 ? test : test.slice(0, at)
}

interface Located {
  readonly key: string
  readonly change: string
  readonly file?: string
  readonly line?: number
}

const locate = (report: MutationReport, key: string): Located => {
  const found = Object.entries(report.files)
    .flatMap(([file, entry]) => entry.mutants.filter((mutant) => mutant.id === key).map((mutant) => ({ file, mutant })))
    .at(0)
  return found === undefined
    ? { key, change: "" }
    : {
        key,
        change: `（${found.mutant.mutatorName}で${found.mutant.replacement}に置き換え）`,
        file: found.file,
        line: found.mutant.location.start.line
      }
}

const position = (located: Located): Pick<Annotation, "file" | "line"> => ({
  ...(located.file === undefined ? {} : { file: located.file }),
  ...(located.line === undefined ? {} : { line: located.line })
})

const describeKillers = (killers: ReadonlyArray<string>): string =>
  killers.length === 0 ? "テスト" : killers.map((killer) => `「${killer}」`).join("、")

export const regressionAdvice = "mutator acceptで通さないでください。弱めたテストを戻すか、同じ振る舞いを確かめるテストを足してください。"

const regression = (report: MutationReport, finding: Finding): Annotation => {
  const located = locate(report, finding.key ?? "")
  return {
    level: "error",
    title: "テストが弱くなった",
    message: `変わっていないコードのミュータント${located.key}${located.change}を、前は${describeKillers(finding.previousKillers ?? [])}が検出していましたが、今はどのテストも検出しません。${regressionAdvice}`,
    ...position(located)
  }
}

const gap = (report: MutationReport, finding: Finding): Annotation => {
  const located = locate(report, finding.key ?? "")
  return {
    level: "warning",
    title: "テストが検出できないミュータント",
    message: `ミュータント${located.key}${located.change}を、どのテストも検出しません。テストが足りないのか、コードが要らないのかを見直してください。どんな入力でも振る舞いが変わらない等価ミュータントだけは、mutator accept ${located.key} --reason <理由>で記録できます。`,
    ...position(located)
  }
}

const noKills = (finding: Finding): Annotation => ({
  level: "warning",
  title: "何も検出しない新しいテスト",
  message: `「${finding.test ?? ""}」は、どのミュータントも検出しません。振る舞いを確かめるアサーションがあるかを見直してください。`
})

const removedTest = (report: MutationReport, test: string): Annotation => {
  const file = fileOfTest(test)
  const renamed = (report.testChanges?.added ?? []).some((added) => fileOfTest(added) === file)
  return {
    level: "warning",
    title: renamed ? "テストを消したか、題名を変えた" : "テストを消した",
    message: `「${test}」を消しました。${
      renamed ? "同じファイルにテストを足しているので、題名を変えただけかもしれません。題名を変えただけなら、そのままでかまいません。" : ""
    }他のテストが同じミュータントを検出していれば、失敗にはしません。意図した削除かを、人が確かめてください。`,
    file
  }
}

const caveat = (warning: { readonly file?: string; readonly message: string }): Annotation => ({
  level: "warning",
  title: "ミューテーションテストの結果を疑わせる事情",
  message: warning.message,
  ...(warning.file === undefined ? {} : { file: warning.file })
})

const unavailable: Annotation = {
  level: "error",
  title: "基準と比べられなかった",
  message:
    "基準のコミットで全件を実行したのに、mutatorが基準の結果を使えませんでした（comparison: unavailable）。テストが弱くなったかを確かめられないので失敗にします。基準に写す環境のファイル（mutation-report.tsのisEnvironmentFile）が、mutatorの環境ハッシュに入るファイルと合っているかを確かめてください。"
}

const guide = "node_modules/@mizchi/mutator/skills/mutation-test-loop/SKILL.md"

export const reviewFindings = (report: MutationReport | undefined, path: string): Review => {
  if (report === undefined) {
    return {
      lines: [
        formatAnnotation({
          level: "error",
          title: "ミューテーションテストの結果が無い",
          message: `${path}がありません。先にmutatorを--reporter jsonを付けて実行してください。`
        })
      ]
    }
  }
  const of = (kind: string): ReadonlyArray<Finding> => report.findings.filter((finding) => finding.kind === kind)
  const regressed = new Set(of("detectionRegression").map((finding) => finding.key))
  const regressions = of("detectionRegression").map((finding) => regression(report, finding))
  const gaps = of("mutationGap")
    .filter((finding) => !regressed.has(finding.key))
    .map((finding) => gap(report, finding))
  const idle = of("newTestNoKills").map((finding) => noKills(finding))
  const caveats = (report.warnings ?? []).map((warning) => caveat(warning))
  const removed = (report.testChanges?.removed ?? []).map((test) => removedTest(report, test))
  const broken = report.comparison === "unavailable"
  return {
    lines: [
      ...[...(broken ? [unavailable] : []), ...regressions, ...idle, ...removed, ...caveats, ...gaps].map((annotation) =>
        formatAnnotation(annotation)
      ),
      ...(gaps.length === 0
        ? []
        : [
            `テストが検出できないミュータントは失敗にしません。テストが足りないのか、コードが要らないのかを見直してください。手順は${guide}にあります。`
          ])
    ],
    counts: { regressions: regressions.length, idle: idle.length, gaps: gaps.length, removed: removed.length }
  }
}

export interface Summary {
  readonly line: string
  readonly exitCode: 0 | 1
}

export const summarize = (lines: ReadonlyArray<string>, counts?: MutatorCounts): Summary => {
  const errors = lines.filter((line) => line.startsWith("::error")).length
  const warnings = lines.filter((line) => line.startsWith("::warning")).length
  const detail =
    counts === undefined
      ? ""
      : `（うちmutatorの報告: テストが弱くなった箇所${counts.regressions}件、何も検出しない新しいテスト${counts.idle}件、テストが検出できないミュータント${counts.gaps}件、消したテスト${counts.removed}件）`
  return {
    line: `判定の結果: エラー${errors}件、警告${warnings}件${detail}。${errors > 0 ? "エラーがあるので失敗にします。" : "エラーはありません。"}`,
    exitCode: errors > 0 ? 1 : 0
  }
}

export const reviewBaselineFailure = (reason: string): string =>
  formatAnnotation({
    level: "error",
    title: "比較の基準を作れなかった",
    message: `${reason} 基準が無いと、テストが弱くなったかを確かめられないので失敗にします。`
  })

const SKIPPED = /^warning: (?<file>.+?):(?<line>\d+) skips a test in the change, so it checks nothing: (?<text>.*)$/gmu

export const reviewSkippedTests = (output: string): ReadonlyArray<string> =>
  [...output.matchAll(SKIPPED)].map((match) =>
    formatAnnotation({
      level: "warning",
      title: "飛ばしたテスト",
      file: match.groups?.["file"] ?? "",
      line: Number(match.groups?.["line"]),
      message: `変更の中でテストを飛ばしています（${match.groups?.["text"] ?? ""}）。飛ばしたテストは何も確かめません。`
    })
  )

const isMutatorSetting = (file: string): boolean => /^mutator\.config\.[^/]+$/u.test(file) || file === "mutator.accepted.json"
const isTestSetting = (file: string, setupFiles: ReadonlySet<string>): boolean =>
  /^vitest\.config\.[^/]+$/u.test(file) || setupFiles.has(file)
const isTypeScriptSetting = (file: string): boolean => /^tsconfig[^/]*\.json$/u.test(file)
const isJudge = (file: string): boolean =>
  ["scripts/mutation-diff.ts", "scripts/mutation-report.ts", "package.json", "lefthook.yml"].includes(file) ||
  file.startsWith(".github/workflows/")

const settingChange = (file: string, setupFiles: ReadonlySet<string>): Annotation | undefined => {
  if (isMutatorSetting(file)) {
    return {
      level: "warning",
      title: "ミューテーションテストの設定が変わった",
      file,
      message: `${file}が変わりました。検査する範囲が狭まっていないか、動作の変わる壊し方を記録していないかを確かめてください。`
    }
  }
  if (isTestSetting(file, setupFiles)) {
    return {
      level: "warning",
      title: "テストの設定が変わった",
      file,
      message: `${file}が変わりました。テストの設定と準備のファイルは、expectを無力化するなどして、テストを弱めずに判定を外せます。人が確かめてください。`
    }
  }
  if (isTypeScriptSetting(file)) {
    return {
      level: "warning",
      title: "TypeScriptの設定が変わった",
      file,
      message: `${file}が変わりました。型の合わないミュータントはCompileErrorになって比べる対象から外れるので、検査する範囲が狭まっていないかを確かめてください。`
    }
  }
  if (isJudge(file)) {
    return {
      level: "warning",
      title: "テストを弱めた変更の判定が変わった",
      file,
      message: `${file}が変わりました。判定のスクリプトや、それを呼ぶ所（package.jsonのscripts、lefthook.yml、ワークフロー）を書き換えると、テストを弱めた変更を通せます。人が確かめてください。`
    }
  }
  return undefined
}

export const reviewSettingChanges = (
  changedFiles: ReadonlyArray<string>,
  setupFiles: ReadonlyArray<string> = []
): ReadonlyArray<string> => {
  const setup = new Set(setupFiles)
  return changedFiles.flatMap((file) => {
    const annotation = settingChange(file, setup)
    return annotation === undefined ? [] : [formatAnnotation(annotation)]
  })
}

export const missingFrom = (before: ReadonlyArray<string>, after: ReadonlyArray<string>): ReadonlyArray<string> => {
  const kept = new Set(after)
  return before.filter((file) => !kept.has(file))
}

export const reviewDroppedTests = (files: ReadonlyArray<string>): ReadonlyArray<string> =>
  files.map((file) =>
    formatAnnotation({
      level: "error",
      title: "テストファイルを集めなくなった",
      file,
      message: `${file}は、分岐点のVitestの設定では集めていたのに、今の設定では集めていません。テストファイルを残したまま対象から外すと、そのテストを消したのと同じになり、テストを弱めた変更として検出できません。vitest.config.*のincludeとexcludeを戻してください。`
    })
  )

export const reviewDroppedSources = (files: ReadonlyArray<string>): ReadonlyArray<string> =>
  files.map((file) =>
    formatAnnotation({
      level: "error",
      title: "ミューテーションテストの対象から外れた",
      file,
      message: `${file}は、分岐点のmutatorの設定では対象だったのに、今の設定では対象外です。対象から外すと、そのコードのテストを弱めても検出できません。mutator.config.*のincludeとexcludeを戻してください。`
    })
  )

export const reviewUnreadableReport = (path: string, detail: string): string =>
  formatAnnotation({
    level: "error",
    title: "ミューテーションテストの結果を読めなかった",
    message: `${path}の形が、判定の想定と違います。mutatorを上げたときは、scripts/mutation-report.tsのMutationReportを合わせてください。${detail}`
  })

export interface Options {
  readonly ref: string
  readonly skipWithoutBase: boolean
}

export const parseOptions = (argv: ReadonlyArray<string>): Options | string => {
  const unknown = argv.filter((arg) => arg.startsWith("-") && arg !== "--skip-without-base")
  const refs = argv.filter((arg) => !arg.startsWith("-"))
  if (unknown.length > 0) {
    return `知らない指定です: ${unknown.join(" ")}`
  }
  if (refs.length > 1) {
    return `基準のrefは1つだけ指定できます: ${refs.join(" ")}`
  }
  return {
    ref: refs[0] ?? "origin/main",
    skipWithoutBase: argv.includes("--skip-without-base")
  }
}

const UNDETECTED: ReadonlySet<string> = new Set(["Survived", "NoCoverage"])
const DETECTED_ON_RERUN: ReadonlySet<string> = new Set(["Killed", "Timeout", "RuntimeError", "CompileError"])

const mutants = (report: MutationReport): ReadonlyMap<string, MutantRecord> =>
  new Map(Object.values(report.files).flatMap((entry) => entry.mutants.map((mutant) => [mutant.id, mutant] as const)))

export interface SnapshotRow {
  readonly scopeHash: string
  readonly status: string
  readonly matrix: boolean
}

const SnapshotRows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) })

export const snapshotRows = (snapshot: unknown): ReadonlyMap<string, SnapshotRow> =>
  new Map(
    Schema.decodeUnknownSync(SnapshotRows)(snapshot).rows.flatMap((row) =>
      typeof row[0] === "string" && typeof row[3] === "string" && typeof row[4] === "string"
        ? [[row[0], { scopeHash: row[3], status: row[4], matrix: row[9] === 1 }] as const]
        : []
    )
  )

const SnapshotDeps = Schema.Struct({ deps: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))) })

export const snapshotDeps = (snapshot: unknown): ReadonlyMap<string, ReadonlyArray<string>> =>
  new Map(Object.entries(Schema.decodeUnknownSync(SnapshotDeps)(snapshot).deps ?? {}))

export const touchedTests = (
  current: MutationReport | undefined,
  changedFiles: ReadonlyArray<string>,
  deps: ReadonlyArray<ReadonlyMap<string, ReadonlyArray<string>>>
): ((test: string) => boolean) => {
  const named = new Set([
    ...(current?.testChanges?.changed ?? []),
    ...(current?.testChanges?.removed ?? []),
    ...(current?.selectionReasons ?? []).flatMap((reason) => reason.tests)
  ])
  const changed = new Set(changedFiles)
  return (test) => {
    const file = fileOfTest(test)
    return named.has(test) || changed.has(file) || deps.some((map) => (map.get(file) ?? []).some((dep) => changed.has(dep)))
  }
}

export const unselectedCandidates = (
  base: MutationReport,
  current: MutationReport,
  baseRows: ReadonlyMap<string, SnapshotRow>,
  currentRows: ReadonlyMap<string, SnapshotRow>,
  touched: (test: string) => boolean
): ReadonlyArray<string> => {
  const reported = new Set(current.findings.filter((finding) => finding.kind === "detectionRegression").map((finding) => finding.key))
  return [...mutants(base).values()]
    .filter((mutant) => {
      const before = baseRows.get(mutant.id)
      const now = currentRows.get(mutant.id)
      return (
        mutant.status === "Killed" &&
        mutant.killedBy.some((test) => touched(test)) &&
        before !== undefined &&
        now !== undefined &&
        before.scopeHash === now.scopeHash &&
        !(now.status === "Killed" && now.matrix) &&
        !reported.has(mutant.id)
      )
    })
    .map((mutant) => mutant.id)
}

export const reviewUnselected = (base: MutationReport, keys: ReadonlyArray<string>, rerun: MutationReport): ReadonlyArray<string> => {
  const before = mutants(base)
  const after = mutants(rerun)
  return keys.flatMap((key) => {
    const status = after.get(key)?.status
    if (status !== undefined && DETECTED_ON_RERUN.has(status)) {
      return []
    }
    const located = locate(base, key)
    return [
      formatAnnotation(
        status !== undefined && UNDETECTED.has(status)
          ? {
              level: "error",
              title: "テストが弱くなった",
              message: `変わっていないコードのミュータント${key}${located.change}を、前は${describeKillers(before.get(key)?.killedBy ?? [])}が検出していましたが、差分の実行で選ばれなかったため実行し直すと、どのテストも検出しませんでした。${regressionAdvice}`,
              ...position(located)
            }
          : {
              level: "error",
              title: "実行し直しの結果が想定外",
              message: `ミュータント${key}を実行し直した結果が「${status ?? "結果なし"}」でした。テストが弱くなったかを確かめられないので失敗にします。`,
              ...position(located)
            }
      )
    ]
  })
}

const NOT_RUN = /^not run: (?<detail>.+)$/mu

export const reviewNotRun = (output: string): ReadonlyArray<string> => {
  const detail = NOT_RUN.exec(output)?.groups?.["detail"]
  return detail === undefined
    ? []
    : [
        formatAnnotation({
          level: "error",
          title: "実行しなかったミュータントがある",
          message: `差分の実行で、実行しなかったミュータントがあります（${detail}）。テストが弱くなったかを確かめきれないので失敗にします。mutator.config.*のtimeBudgetやmutantsPerLineを外してください。`
        })
      ]
}

const RUN_LIMITS: ReadonlyArray<readonly [string, string]> = [
  ["since", "実行するミュータントを減らす"],
  ["timeBudget", "実行するミュータントを減らす"],
  ["mutantsPerLine", "実行するミュータントを減らす"],
  ["shard", "実行するミュータントを減らす"],
  ["reportDir", "結果の置き場所を変える"],
  ["sharedCache", "基準と今の結果を同じ置き場所（.git/mutator）に読み書きする"],
  ["runner", "判定がテストを集める設定と食い違う"],
  ["vitestConfig", "判定がテストを集める設定と食い違う"],
  ["jestConfig", "判定がテストを集める設定と食い違う"],
  ["playwrightConfig", "判定がテストを集める設定と食い違う"]
]

export const reviewRunLimits = (config: object | undefined, path: string): ReadonlyArray<string> => {
  const found = RUN_LIMITS.filter(([key]) => config !== undefined && Object.hasOwn(config, key))
  return found.length === 0
    ? []
    : [
        formatAnnotation({
          level: "error",
          title: "判定と合わないmutatorの設定",
          file: path,
          message: `${path}に${found.map(([key, reason]) => `${key}（${reason}）`).join("、")}があります。テストを弱めた変更を確かめきれないので、外してください。`
        })
      ]
}

export const pendingKeys = (report: MutationReport): ReadonlyArray<string> =>
  [...mutants(report).values()].filter((mutant) => mutant.status === "Pending").map((mutant) => mutant.id)

const LISTED = 5

const listed = (keys: ReadonlyArray<string>): string => `${keys.slice(0, LISTED).join("、")}${keys.length > LISTED ? "など" : ""}`

const splitAdvice = "テストを弱めていないのに失敗するときは、設定の変更を別のPRに分けてください。"

export const recheckTargets = (
  original: MutationReport,
  candidates: ReadonlyArray<string>,
  touched: (test: string) => boolean
): ReadonlyArray<string> => {
  const records = mutants(original)
  return candidates.filter((key) => {
    const record = records.get(key)
    return record !== undefined && record.status === "Killed" && record.killedBy.some((test) => touched(test))
  })
}

export interface Recheck {
  readonly listed: ReadonlySet<string>
  readonly report?: MutationReport
}

type DroppedVerdict =
  | { readonly kind: "notDropped" }
  | { readonly kind: "hidden" }
  | { readonly kind: "changedSource" }
  | { readonly kind: "weakened" }
  | { readonly kind: "unknown"; readonly where: string; readonly status: string | undefined }

const judgeOriginal = (record: MutantRecord | undefined): DroppedVerdict => {
  if (record === undefined || record.status === "Pending") {
    return { kind: "unknown", where: "基準のコミットで分岐点の設定のまま", status: record?.status }
  }
  return record.status === "Killed" ? { kind: "hidden" } : { kind: "notDropped" }
}

const judgeRecheck = (key: string, recheck: Recheck | undefined, rechecked: ReadonlyMap<string, MutantRecord>): DroppedVerdict => {
  if (recheck !== undefined && !recheck.listed.has(key)) {
    return { kind: "changedSource" }
  }
  const status = rechecked.get(key)?.status
  if (status !== undefined && DETECTED_ON_RERUN.has(status)) {
    return { kind: "hidden" }
  }
  return status !== undefined && UNDETECTED.has(status)
    ? { kind: "weakened" }
    : { kind: "unknown", where: "今の作業ツリーで分岐点の設定のまま", status }
}

export const reviewDroppedMutants = (
  original: MutationReport,
  candidates: ReadonlyArray<string>,
  touched: (test: string) => boolean,
  recheck?: Recheck
): ReadonlyArray<string> => {
  const records = mutants(original)
  const rechecked = recheck?.report === undefined ? new Map<string, MutantRecord>() : mutants(recheck.report)
  const targets = new Set(recheckTargets(original, candidates, touched))
  const unknown = (key: string, where: string, status: string | undefined): string =>
    formatAnnotation({
      level: "error",
      title: "設定で外れたミュータントを確かめられなかった",
      message: `設定で比べる対象から外れたミュータント${key}を、${where}実行し直した結果が「${status ?? "結果なし"}」でした。テストが弱くなったかを確かめられないので失敗にします。${splitAdvice}`,
      ...position(locate(original, key))
    })
  const errors: Array<string> = []
  const hidden: Array<string> = []
  const changedSource: Array<string> = []
  for (const key of candidates) {
    const record = records.get(key)
    const verdict =
      record === undefined || record.status === "Pending" || record.status !== "Killed" || !targets.has(key)
        ? judgeOriginal(record)
        : judgeRecheck(key, recheck, rechecked)
    if (verdict.kind === "unknown") {
      errors.push(unknown(key, verdict.where, verdict.status))
    } else if (verdict.kind === "weakened" && record !== undefined) {
      const located = locate(original, key)
      errors.push(
        formatAnnotation({
          level: "error",
          title: "テストを弱めて、設定で比べる対象から外した",
          message: `ミュータント${key}${located.change}は、分岐点の設定では${describeKillers(record.killedBy.filter((test) => touched(test)))}が検出していましたが、今の設定では比べる対象から外れています。今の作業ツリーを分岐点の設定のまま実行し直すと、どのテストも検出しませんでした。${regressionAdvice}${splitAdvice}`,
          ...position(located)
        })
      )
    } else if (verdict.kind === "hidden") {
      hidden.push(key)
    } else if (verdict.kind === "changedSource") {
      changedSource.push(key)
    }
  }
  return [
    ...errors,
    ...(hidden.length === 0
      ? []
      : [
          formatAnnotation({
            level: "warning",
            title: "ミュータントが設定で外れた",
            message: `今のmutatorかテストの設定で、分岐点の設定では検出していたミュータントが${hidden.length}件、比べる対象から外れました（${listed(hidden)}）。それを検出していたテストは変わっていないか、今も検出しますが、検査する範囲が狭まっていないかを確かめてください。`
          })
        ]),
    ...(changedSource.length === 0
      ? []
      : [
          formatAnnotation({
            level: "warning",
            title: "設定で外れ、ソースも変わったミュータント",
            message: `設定で比べる対象から外れたミュータントのうち${changedSource.length}件は、ソースが変わって今の作業ツリーに無いので、テストが弱くなったかを確かめていません（${listed(changedSource)}）。ソースの変更は判定の対象外です。`
          })
        ])
  ]
}

export const reviewTrackedMutator = (tracked: ReadonlyArray<string>): ReadonlyArray<string> =>
  tracked.length === 0
    ? []
    : [
        formatAnnotation({
          level: "error",
          title: ".mutatorが追跡されている",
          file: tracked[0] ?? ".mutator",
          message: `.mutatorの中のファイル（${tracked.length}件）がGitで追跡されています。.mutatorは実行のたびに作り直す結果なので、git rm -r --cached .mutatorで追跡を外してください。`
        })
      ]

export const MUTATOR_CONFIG_FILES = [
  "mutator.config.ts",
  "mutator.config.mts",
  "mutator.config.mjs",
  "mutator.config.js",
  "mutator.config.json"
]

const ENVIRONMENT_FILE =
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|tsconfig.*\.json|vitest\.config\..+|mutator\.config\..+|\.npmrc)$/u

export const isEnvironmentFile = (name: string): boolean => ENVIRONMENT_FILE.test(name)

const SETTING_FILE = /^(?:tsconfig.*\.json|vitest\.config\..+|mutator\.config\..+)$/u

export const isSettingFile = (name: string): boolean => SETTING_FILE.test(name)
