import * as vscode from "vscode"
import { Effect, Schema } from "effect"
import { currentReplacement, offsetsOf } from "../../core/fix.ts"
import { currentPlace, fixPlace, type CurrentPlace, type FixPlace } from "../../layers/vscode/viewer/anchors.ts"
import type { FindingComments } from "../../layers/vscode/viewer/finding-comments.ts"
import type { FindingTarget } from "../../layers/vscode/viewer/finding-thread.ts"
import { openCriterion } from "../../layers/vscode/viewer/open.ts"
import { FileAccessFailed, FixOutdated, InvalidCommandArguments, type CommandError } from "../../services/errors.ts"
import type { COMMAND_USE_CASES } from "./command-use-cases.ts"
import { defineCommand } from "./commands.ts"

const OPEN_CURRENT = "reviewdesk.openCurrent"

const APPLY_FIX = "reviewdesk.applyFix"

const OPEN_CRITERION = "reviewdesk.openCriterion"

type ThreadCommandId = typeof OPEN_CURRENT | typeof APPLY_FIX | typeof OPEN_CRITERION

const show = (place: CurrentPlace): Effect.Effect<void> =>
  Effect.promise(async () => {
    await vscode.window.showTextDocument(place.uri, { selection: new vscode.Range(place.line, 0, place.line, 0) })
  })

const threadCommand = <Id extends ThreadCommandId>(
  id: Id,
  useCase: (typeof COMMAND_USE_CASES)[Id],
  comments: FindingComments,
  run: (target: FindingTarget) => Effect.Effect<unknown, CommandError>
) =>
  defineCommand(id, useCase, Schema.Unknown, (thread) =>
    Effect.fromNullishOr([...comments.targets].find(([known]) => known === thread)?.[1]).pipe(
      Effect.mapError(() => new InvalidCommandArguments({ command: id, detail: "not a finding thread" })),
      Effect.flatMap(run)
    )
  )

const openCurrent = (comments: FindingComments) =>
  threadCommand(OPEN_CURRENT, "workspace-file.open", comments, (target) =>
    Effect.gen(function* () {
      const place = yield* Effect.fromNullishOr(yield* currentPlace(target)).pipe(
        Effect.mapError(() => new InvalidCommandArguments({ command: OPEN_CURRENT, detail: "the file is not in the workspace" }))
      )

      return yield* show(place)
    })
  )

const applyTo = (place: FixPlace) =>
  Effect.gen(function* () {
    const document = yield* Effect.promise(() => Promise.resolve(vscode.workspace.openTextDocument(place.uri)))
    const text = document.getText()
    const replacement = currentReplacement(place.snapshot, place.span, place.fix, text)
    const offsets = replacement === undefined ? undefined : offsetsOf(text, replacement.deletedRegion)

    if (replacement === undefined || offsets === undefined) {
      return yield* new FixOutdated({ file: place.file })
    }

    const start = document.positionAt(offsets.start)
    const edit = new vscode.WorkspaceEdit()
    edit.replace(place.uri, new vscode.Range(start, document.positionAt(offsets.end)), replacement.insertedContent)

    return yield* Effect.promise(async () => {
      await vscode.workspace.applyEdit(edit)
      await vscode.window.showTextDocument(document, {
        selection: new vscode.Range(start, document.positionAt(offsets.start + replacement.insertedContent.length))
      })
    })
  })

const applyFix = (comments: FindingComments) =>
  threadCommand(APPLY_FIX, "fix.apply", comments, (target) =>
    Effect.gen(function* () {
      const place = yield* Effect.fromNullishOr(fixPlace(target)).pipe(
        Effect.mapError(
          () => new InvalidCommandArguments({ command: APPLY_FIX, detail: "the finding has no suggested change in the workspace" })
        )
      )

      return yield* applyTo(place)
    })
  )

const showCriterion = (comments: FindingComments) =>
  threadCommand(OPEN_CRITERION, "criterion.open", comments, ({ run, guid, source }) => {
    const ruleId = run.findings.find((finding) => finding.guid === guid)?.ruleId

    return Effect.tryPromise({
      try: async () => ruleId !== undefined && (await openCriterion(source, run, ruleId, vscode.ViewColumn.Beside)),
      catch: (error) => new FileAccessFailed({ path: source, detail: String(error) })
    }).pipe(
      Effect.flatMap((opened) =>
        opened ? Effect.void : Effect.fail(new InvalidCommandArguments({ command: OPEN_CRITERION, detail: "the finding has no criterion" }))
      )
    )
  })

export const threadCommands = (comments: FindingComments) => [openCurrent(comments), applyFix(comments), showCriterion(comments)]
