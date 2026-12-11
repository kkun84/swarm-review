/**
 * レビューの実行1回分を表すデータと、`results.sarif`との相互変換。
 *
 * 形式の仕様はdocs/review-run-format.mdにある。このモジュールが仕様の実装で、
 * 拡張機能のビューアーとスキルの書き出しスクリプトの両方がこれを使う。
 */

/** 形式の版。`run.properties.reviewRun.formatVersion`に書く。 */
export const FORMAT_VERSION = 1

/** 実行の完成を表すファイルの名前。 */
export const RESULTS_FILE = "results.sarif"

export type ReviewKind = "file" | "folder" | "diff"
export type Level = "error" | "warning" | "note"
export type DiffSide = "before" | "after"
export type DiffStatus = "added" | "deleted" | "modified"

/** SARIFの`region`。行と列は1始まり。`endColumn`は範囲の最後の文字の次の列。 */
export interface Region {
  readonly startLine: number
  readonly startColumn?: number
  readonly endLine?: number
  readonly endColumn?: number
}

/** レビュー観点1件。 */
export interface Criterion {
  /** 観点ファイルの相対パスから拡張子を除いたもの。 */
  readonly id: string
  /** 表示名。観点ファイルの最初の見出し。 */
  readonly name: string
  /** 実行ディレクトリ内の観点ファイルのコピー。 */
  readonly snapshot: string
}

/** レビューしたファイル1件。 */
export interface Artifact {
  /** 実行ディレクトリからの相対パス(`snapshot/...`)。 */
  readonly uri: string
  /** レビュー対象のフォルダ(差分では変更前か変更後のフォルダ)からの相対パス。 */
  readonly originalPath: string
  readonly encoding: string
  /** スナップショットを保存したか。指摘の無いファイルは保存しない。 */
  readonly snapshotStored: boolean
}

/** 指摘1件。 */
export interface Finding {
  readonly guid: string
  readonly criterionId: string
  readonly level: Level
  readonly message: string
  readonly artifactIndex: number
  readonly region: Region
}

/** 差分のあったファイル1件。`before`と`after`は`artifacts`の添字。 */
export interface DiffPair {
  readonly path: string
  readonly status: DiffStatus
  readonly before: number | null
  readonly after: number | null
}

export interface DiffInfo {
  readonly before: string
  readonly after: string
  readonly pairs: ReadonlyArray<DiffPair>
}

/** 実行1回分。 */
export interface ReviewRun {
  readonly kind: ReviewKind
  readonly tool: { readonly name: string; readonly version: string }
  /** ISO 8601のUTC時刻。 */
  readonly startTime: string
  readonly endTime: string
  /** 全ての観点のレビューを終えたか。 */
  readonly successful: boolean
  /** レビューを頼まれた対象。ワークスペースからの相対パス。 */
  readonly targets: ReadonlyArray<string>
  readonly criteria: ReadonlyArray<Criterion>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly findings: ReadonlyArray<Finding>
  readonly diff?: DiffInfo
}

const SCHEMA_URI = "https://json.schemastore.org/sarif-2.1.0.json"

const regionJson = (region: Region): Record<string, number> => {
  const json: Record<string, number> = { startLine: region.startLine }
  if (region.startColumn !== undefined) json["startColumn"] = region.startColumn
  if (region.endLine !== undefined) json["endLine"] = region.endLine
  if (region.endColumn !== undefined) json["endColumn"] = region.endColumn
  return json
}

const diffJson = (diff: DiffInfo | undefined): Record<string, unknown> =>
  diff === undefined ? {} : { before: { path: diff.before }, after: { path: diff.after }, pairs: diff.pairs }

/** 実行をSARIF 2.1.0のオブジェクトにする。 */
export const toSarif = (run: ReviewRun) => ({
  $schema: SCHEMA_URI,
  version: "2.1.0" as const,
  runs: [
    {
      tool: {
        driver: {
          name: run.tool.name,
          version: run.tool.version,
          rules: run.criteria.map((criterion) => ({
            id: criterion.id,
            name: criterion.name,
            properties: { reviewRun: { criteriaSnapshot: criterion.snapshot } }
          }))
        }
      },
      invocations: [{ executionSuccessful: run.successful, startTimeUtc: run.startTime, endTimeUtc: run.endTime }],
      columnKind: "utf16CodeUnits" as const,
      artifacts: run.artifacts.map((artifact) => ({
        location: { uri: artifact.uri },
        roles: ["analysisTarget" as const],
        encoding: artifact.encoding,
        properties: { reviewRun: { originalPath: artifact.originalPath, snapshotStored: artifact.snapshotStored } }
      })),
      results: run.findings.map((finding) => ({
        guid: finding.guid,
        ruleId: finding.criterionId,
        ruleIndex: run.criteria.findIndex((criterion) => criterion.id === finding.criterionId),
        level: finding.level,
        message: { text: finding.message, markdown: finding.message },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: run.artifacts[finding.artifactIndex]?.uri, index: finding.artifactIndex },
              region: regionJson(finding.region)
            }
          }
        ]
      })),
      properties: {
        reviewRun: { formatVersion: FORMAT_VERSION, kind: run.kind, targets: run.targets, ...diffJson(run.diff) }
      }
    }
  ]
})

/** `results.sarif`の本文を作る。 */
export const renderSarif = (run: ReviewRun): string => `${JSON.stringify(toSarif(run), undefined, 2)}\n`
