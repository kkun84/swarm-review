import { Option, Schema } from "effect"
import * as vscode from "vscode"
import { baseName } from "../../../core/paths.ts"
import { RESULT_EXTENSION } from "../../../core/review-run.ts"

export const SCHEME = "swarm-review"

export interface SnapshotRef {
  readonly folder: string
  readonly file: string
  readonly uri: string
}

export const snapshotUri = (ref: SnapshotRef, displayPath: string): vscode.Uri =>
  vscode.Uri.from({
    scheme: SCHEME,
    path: `/${baseName(ref.file).slice(0, -RESULT_EXTENSION.length)}/${displayPath}`,
    query: JSON.stringify(ref)
  })

const SnapshotQuery = Schema.fromJsonString(Schema.Struct({ folder: Schema.String, file: Schema.String, uri: Schema.String }))

const decodeQuery = Schema.decodeUnknownOption(SnapshotQuery)

export const parseSnapshotUri = (uri: vscode.Uri): SnapshotRef | undefined =>
  uri.scheme === SCHEME ? Option.getOrUndefined(decodeQuery(uri.query)) : undefined
