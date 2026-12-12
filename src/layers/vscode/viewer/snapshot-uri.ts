import { Option, Schema } from "effect"
import * as vscode from "vscode"
import { baseName } from "../../../core/paths.ts"

export const SCHEME = "swarm-review"

export interface SnapshotRef {
  readonly folder: string
  readonly directory: string
  readonly uri: string
  readonly encoding: string
}

export const snapshotUri = (ref: SnapshotRef, displayPath: string): vscode.Uri =>
  vscode.Uri.from({ scheme: SCHEME, path: `/${baseName(ref.directory)}/${displayPath}`, query: JSON.stringify(ref) })

const SnapshotQuery = Schema.fromJsonString(
  Schema.Struct({ folder: Schema.String, directory: Schema.String, uri: Schema.String, encoding: Schema.String })
)

const decodeQuery = Schema.decodeUnknownOption(SnapshotQuery)

export const parseSnapshotUri = (uri: vscode.Uri): SnapshotRef | undefined =>
  uri.scheme === SCHEME ? Option.getOrUndefined(decodeQuery(uri.query)) : undefined
