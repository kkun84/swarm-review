import { Option, Schema } from "effect"
import * as vscode from "vscode"
import { baseName } from "../../../core/paths.ts"
import { RESULT_EXTENSION } from "../../../core/review-run.ts"

export const SCHEME = "swarm-review"

export interface ArtifactRef {
  readonly folder: string
  readonly file: string
  readonly artifact: number | null
}

export const artifactUri = (ref: ArtifactRef, displayPath: string): vscode.Uri =>
  vscode.Uri.from({
    scheme: SCHEME,
    path: `/${baseName(ref.file).slice(0, -RESULT_EXTENSION.length)}/${displayPath}`,
    query: JSON.stringify(ref)
  })

const ArtifactQuery = Schema.fromJsonString(
  Schema.Struct({ folder: Schema.String, file: Schema.String, artifact: Schema.NullOr(Schema.Int) })
)

const decodeQuery = Schema.decodeUnknownOption(ArtifactQuery)

export const parseArtifactUri = (uri: vscode.Uri): ArtifactRef | undefined =>
  uri.scheme === SCHEME ? Option.getOrUndefined(decodeQuery(uri.query)) : undefined
