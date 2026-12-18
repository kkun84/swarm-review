import * as vscode from "vscode"
import { Effect } from "effect"
import { parseSarif } from "../../../core/parse-run.ts"
import type { ResponseActionKind } from "../../../core/finding-response.ts"
import { resultId } from "../../../core/review-run.ts"
import type { RunEntry } from "../../../services/history.ts"
import { readResultText, writeReply } from "../../../services/result-file.ts"
import { personAuthor } from "../author.ts"
import { atUri } from "../workspace.ts"
import { recoverRunEntry, statUri, toRunEntry, type ParsedRun, type RunCache } from "./run-cache.ts"

const displayFile = (uri: vscode.Uri): string => {
  const folder = vscode.workspace.getWorkspaceFolder(uri)

  if (folder !== undefined) return vscode.workspace.asRelativePath(uri, false)

  return uri.scheme === "file" ? uri.fsPath : uri.toString()
}

export const loadResultUri = (uri: vscode.Uri, cache?: RunCache, publish = false): Effect.Effect<RunEntry> =>
  Effect.suspend(() => {
    const source = uri.toString()
    const id = resultId(uri.path)
    const file = displayFile(uri)
    const version = cache?.beginLoad(source)

    return Effect.gen(function* () {
      const stamp = cache === undefined ? null : yield* statUri(uri)

      if (cache !== undefined && stamp !== null) {
        const cached = cache.cachedFile(source, stamp)

        if (cached !== undefined) {
          const entry = toRunEntry(id, file, cached)

          if (publish) cache.put(source, entry, version)

          return entry
        }
      }

      const target = atUri(uri)

      return yield* target.provide(readResultText(target.file)).pipe(
        Effect.map((text): ParsedRun => {
          const parsed = parseSarif(text)

          return parsed.ok ? { status: "complete", run: parsed.run } : { status: "invalid", reason: parsed.reason }
        }),
        Effect.catchTag("InvalidResultFile", (error) => Effect.succeed<ParsedRun>({ status: "invalid", reason: error.detail })),
        Effect.tap((parsed) =>
          Effect.sync(() => {
            if (cache !== undefined && version !== undefined && stamp !== null) {
              cache.rememberFile(source, version, stamp, parsed)
            }
          })
        ),
        Effect.map((parsed) => toRunEntry(id, file, parsed)),
        recoverRunEntry(id, file),
        Effect.tap((entry) =>
          Effect.sync(() => {
            if (cache !== undefined && publish) cache.put(source, entry, version)
          })
        )
      )
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (cache !== undefined) cache.endLoad(source)
        })
      )
    )
  })

export const replyAtSource = (cache: RunCache, source: string, guid: string, action: ResponseActionKind, text: string) =>
  Effect.gen(function* () {
    const uri = vscode.Uri.parse(source)
    const location = atUri(uri)

    const replied = yield* location.provide(
      writeReply({
        resultFile: location.file,
        guid,
        author: personAuthor(),
        action,
        text
      })
    )

    const entry: RunEntry = { status: "complete", id: resultId(uri.path), file: displayFile(uri), run: replied.run }

    yield* Effect.sync(() => {
      cache.invalidate(source)
      cache.put(source, entry)
    })
  })
