import type { Layer } from "effect"
import { actionOfState, FINDING_STATES, type FindingState } from "../../core/finding-response.ts"
import { normalizePath } from "../../core/paths.ts"
import type { FindingView } from "../../core/replies.ts"
import { replyJson } from "../../core/review-run.ts"
import type { Entropy, FileStore } from "../../services/ports.ts"
import { exportTable, listFindings, replyToFinding, type Exported, type Replied } from "../../services/result-file.ts"
import type { Parsed } from "./cli-args.ts"
import { fromCwd, run, usage, type CliResult } from "./cli-result.ts"

type ReplyJson = ReturnType<typeof replyJson>

type FindingOutput = Omit<FindingView, "replies"> & { readonly replies: ReadonlyArray<ReplyJson> }

export type ResultOutput =
  | { readonly ok: true; readonly resultFile: string; readonly open: number; readonly findings: ReadonlyArray<FindingOutput> }
  | ({ readonly ok: true; readonly resultFile: string; readonly reply: ReplyJson } & Omit<Replied, "reply">)
  | ({ readonly ok: true; readonly resultFile: string; readonly output: string } & Exported)

const findingOutput = (view: FindingView): FindingOutput => ({ ...view, replies: view.replies.map((reply) => replyJson(reply)) })

const isState = (value: string): value is FindingState => FINDING_STATES.some((state) => state === value)

const oneFile = (positionals: ReadonlyArray<string>, cwd: string): string | undefined => {
  const [given, ...extra] = positionals

  return given === undefined || extra.length > 0 ? undefined : normalizePath(fromCwd(cwd, given))
}

export const findings = (
  positionals: ReadonlyArray<string>,
  layer: Layer.Layer<FileStore>,
  cwd: string
): Promise<CliResult<ResultOutput>> => {
  const resultFile = oneFile(positionals, cwd)

  return resultFile === undefined
    ? usage("findingsには結果ファイルを1つだけ指定してください")
    : run(listFindings(resultFile), layer, ({ open, findings: views }) => ({
        ok: true,
        resultFile,
        open,
        findings: views.map((view) => findingOutput(view))
      }))
}

export const table = ({ values, positionals }: Parsed, layer: Layer.Layer<FileStore>, cwd: string): Promise<CliResult<ResultOutput>> => {
  const resultFile = oneFile(positionals, cwd)

  if (resultFile === undefined) return usage("tableには結果ファイルを1つだけ指定してください")

  if (values.output === undefined) return usage("--outputで書き出すCSVファイルを指定してください")

  const output = normalizePath(fromCwd(cwd, values.output))

  return run(exportTable(resultFile, output), layer, (exported) => ({ ok: true, resultFile, output, ...exported }))
}

export const reply = (
  { values, positionals }: Parsed,
  layer: Layer.Layer<FileStore | Entropy>,
  cwd: string
): Promise<CliResult<ResultOutput>> => {
  const resultFile = oneFile(positionals, cwd)
  const { finding, author, agent, state, message } = values

  if (resultFile === undefined) return usage("replyには結果ファイルを1つだけ指定してください")

  if (finding === undefined) return usage("--findingで返信する指摘のguidを指定してください")

  if (author === undefined) return usage("--authorで書いた人の名前を指定してください")

  if (state !== undefined && !isState(state)) return usage(`--stateはopen、completed、not_plannedのどれかです: ${state}`)

  if (message === undefined) return usage("--messageで返信の文を指定してください")

  const request = {
    resultFile,
    guid: finding,
    author: { name: author, kind: agent ? ("agent" as const) : ("person" as const) },
    action: actionOfState(state),
    text: message
  }

  return run(replyToFinding(request), layer, (replied) => ({
    ok: true,
    resultFile,
    open: replied.open,
    guid: replied.guid,
    reply: replyJson(replied.reply)
  }))
}
