import * as vscode from "vscode"
import { isObject } from "../../../core/json-reader.ts"
import { baseName } from "../../../core/paths.ts"

/** スナップショットを読み取り専用で開くURIのスキーム。 */
export const SCHEME = "swarm-review"

export interface SnapshotRef {
  /** 実行ディレクトリ。ワークスペースからの相対パス。 */
  readonly directory: string
  /** 実行ディレクトリからの相対パス。空なら空の文書(差分で片側が無いファイル)。 */
  readonly uri: string
  readonly encoding: string
}

/**
 * スナップショットのURI。パスの末尾を元のファイル名にして、言語モードが拡張子から決まるようにする。
 * 実際の場所はクエリに持つ。
 */
export const snapshotUri = (ref: SnapshotRef, displayPath: string): vscode.Uri =>
  vscode.Uri.from({ scheme: SCHEME, path: `/${baseName(ref.directory)}/${displayPath}`, query: JSON.stringify(ref) })

export const parseSnapshotUri = (uri: vscode.Uri): SnapshotRef | undefined => {
  if (uri.scheme !== SCHEME) {
    return undefined
  }
  try {
    const value: unknown = JSON.parse(uri.query)
    if (!isObject(value)) return undefined
    const { directory, uri: path, encoding } = value
    return typeof directory === "string" && typeof path === "string" && typeof encoding === "string"
      ? { directory, uri: path, encoding }
      : undefined
  } catch {
    return undefined
  }
}
