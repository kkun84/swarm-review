import * as vscode from "vscode"
import { isObject } from "../../../core/json-reader.ts"
import { baseName } from "../../../core/paths.ts"

export const SCHEME = "swarm-review"

export interface SnapshotRef {
  readonly directory: string
  readonly uri: string
  readonly encoding: string
}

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
