import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Result } from "effect"
import { vi } from "vitest"
import { createReply } from "../../core/finding-response.ts"
import { renderSarif, reviewRun, type Finding, type ReviewRun } from "../../core/review-run.ts"
import { CLI_USE_CASES, main } from "./cli.ts"

export type CliCommand = keyof typeof CLI_USE_CASES

type CliRun = Awaited<ReturnType<typeof main>>

interface Workspace {
  readonly root: string
  readonly write: (files: Readonly<Record<string, string | Uint8Array>>) => Promise<void>
  readonly cli: (...argv: ReadonlyArray<string>) => ReturnType<typeof main>
}

const CRITERION = "---\nshortDescription: 命名\nfullDescription: 名前を見る。\n---\n# 命名\n"

export const inWorkspace = async <A>(use: (workspace: Workspace) => Promise<A>): Promise<A> => {
  const root = await mkdtemp(join(tmpdir(), "reviewdesk-cli-"))

  const write = async (files: Readonly<Record<string, string | Uint8Array>>): Promise<void> => {
    await Promise.all(
      Object.entries(files).map(async ([path, content]) => {
        await mkdir(dirname(join(root, path)), { recursive: true })
        await writeFile(join(root, path), content)
      })
    )
  }

  try {
    await write({ "rc/naming.md": CRITERION, "src/a.c": "int a;\n" })

    return await use({ root, write, cli: (...argv) => main(argv, root, "0.0.0") })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export const HISTORY = ".review-history/20261213-073503-e688.reviewdesk.sarif"

export const SERVER = "https://rb.example.com"

const GUID = "00000000-0000-4000-8000-000000000000"

const WARNING: Finding = {
  guid: GUID,
  ruleId: "naming",
  level: "warning",
  message: "a & <b>",
  artifactIndex: 0,
  region: { startLine: 1 },
  replies: []
}

const diffRun: ReviewRun = Result.getOrThrow(
  reviewRun({
    guid: "5f0c6f1e-8d2b-4c3a-9e7d-1a2b3c4d5e6f",
    tool: { name: "reviewdesk", version: "0.1.0" },
    startTime: "2026-12-13T07:35:03.000Z",
    endTime: "2026-12-13T07:40:00.000Z",
    successful: true,
    rules: [{ id: "naming", shortDescription: "命名", fullDescription: "名前を見る。" }],
    criteria: { folder: "review-criteria", documents: [{ ruleId: "naming", body: "# 命名\n" }], unfinished: [] },
    artifacts: [{ side: "after", path: "src/a.c", contents: "int a;\n" }],
    findings: [WARNING],
    kind: "diff",
    diff: {
      before: { revision: { repositoryUri: "svn://example/repo", revisionId: "10" } },
      after: { workingTree: "" },
      changes: [{ status: "added", before: null, after: "src/a.c" }],
      pairs: [{ status: "added", before: null, after: 0 }]
    }
  })
)

export const REVIEW_BOARD_RESULT = renderSarif(diffRun)

const REPLIES = new Map<string, readonly [number, unknown]>([
  [
    `GET ${SERVER}/api/review-requests/5/diffs/?start=0&max-results=1`,
    [200, { diffs: [{ revision: 1, basedir: "/trunk" }], total_results: 1 }]
  ],
  [
    `GET ${SERVER}/api/review-requests/5/diffs/1/files/?start=0&max-results=200`,
    [200, { files: [{ id: 7, dest_file: "trunk/src/a.c" }], total_results: 1 }]
  ],
  [
    `GET ${SERVER}/api/review-requests/5/diffs/1/files/7/`,
    [200, { diff_data: { chunks: [{ lines: [[1, "", "", [], 1, "int a;", [], false]] }] } }]
  ],
  [`POST ${SERVER}/api/review-requests/5/reviews/`, [201, { review: { id: 31 } }]],
  [`POST ${SERVER}/api/review-requests/5/reviews/31/diff-comments/`, [201, { diff_comment: { id: 1 } }]],
  [`PUT ${SERVER}/api/review-requests/5/reviews/31/`, [200, { review: { id: 31 } }]]
])

const NOT_FOUND = [404, { stat: "fail", err: { code: 100, msg: "Object does not exist" } }] as const

interface Received {
  readonly line: string
  readonly authorization: string | null
  readonly body: string
}

export const fakeReviewBoard = (replies: ReadonlyMap<string, readonly [number, unknown]> = REPLIES) => {
  const received: Array<Received> = []

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const line = `${request.method} ${request.url}`
    received.push({ line, authorization: request.headers.get("authorization"), body: await request.text() })
    const [status, json] = replies.get(line) ?? NOT_FOUND

    return Response.json(json, { status })
  }

  vi.stubGlobal("fetch", fetch)
  vi.stubEnv("REVIEWBOARD_API_TOKEN", "secret")

  return received
}

export const releaseFakes = (): void => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
}

const dismissed = Result.getOrThrow(
  createReply({
    id: "0f8fad5b-d9cb-469f-a165-70867728950e",
    time: "2026-12-12T00:00:00.000Z",
    author: { name: "suzuki", kind: "person" },
    action: "dismiss",
    text: "仕様どおり。"
  })
)

const richResult = renderSarif({
  ...diffRun,
  findings: [{ ...WARNING, fix: { description: "名前を変える", lines: ["int count;"] }, replies: [dismissed] }]
})

const begunPaths = async (workspace: Workspace) => {
  const started = await workspace.cli("begin", "--criteria", "rc", "src")

  return "workDirectory" in started.output ? started.output.workDirectory : ""
}

const begunDiff = async (workspace: Workspace) => {
  const started = await workspace.cli("begin", "--criteria", "rc", "--diff")

  return "workDirectory" in started.output ? started.output.workDirectory : ""
}

export interface Scenario {
  readonly command: CliCommand
  readonly label: string
  readonly exitCode: 0 | 1 | 2
  readonly run: (workspace: Workspace) => Promise<CliRun>
}

const NO_FILE = "missing.sarif"

const agentReply = async (workspace: Workspace, state: string, message: string): Promise<CliRun> => {
  await workspace.write({ [HISTORY]: REVIEW_BOARD_RESULT })

  return workspace.cli("reply", "--finding", GUID, "--author", "Copilot", "--agent", "--state", state, "--message", message, HISTORY)
}

export const SCENARIOS: ReadonlyArray<Scenario> = [
  {
    command: "begin",
    label: "パスのレビューを始める",
    exitCode: 0,
    run: (workspace) => workspace.cli("begin", "--criteria", "rc", "src")
  },
  {
    command: "begin",
    label: "差分のレビューを始める",
    exitCode: 0,
    run: (workspace) => workspace.cli("begin", "--criteria", "rc", "--diff")
  },
  {
    command: "begin",
    label: "観点フォルダに観点が無い",
    exitCode: 1,
    run: (workspace) => workspace.cli("begin", "--criteria", "empty", "src")
  },
  { command: "begin", label: "--criteriaが無い", exitCode: 2, run: (workspace) => workspace.cli("begin", "src") },
  {
    command: "check",
    label: "作業フォルダを検査する",
    exitCode: 0,
    run: async (workspace) => workspace.cli("check", await begunPaths(workspace))
  },
  {
    command: "check",
    label: "差分と変更の一覧が無い",
    exitCode: 1,
    run: async (workspace) => workspace.cli("check", await begunDiff(workspace))
  },
  { command: "check", label: "引数が無い", exitCode: 2, run: (workspace) => workspace.cli("check") },
  {
    command: "finish",
    label: "指摘ファイルが揃った実行を終える",
    exitCode: 0,
    run: async (workspace) => {
      const work = await begunPaths(workspace)
      await writeFile(join(work, "findings/naming.jsonl"), `${JSON.stringify({ file: "src/a.c", startLine: 1, message: "m" })}\n`)

      return workspace.cli("finish", work)
    }
  },
  {
    command: "finish",
    label: "指摘ファイルが無い観点がある",
    exitCode: 1,
    run: async (workspace) => workspace.cli("finish", await begunPaths(workspace))
  },
  { command: "finish", label: "引数が無い", exitCode: 2, run: (workspace) => workspace.cli("finish") },
  {
    command: "findings",
    label: "対応の付いた指摘の一覧を読む",
    exitCode: 0,
    run: async (workspace) => {
      await workspace.write({ [HISTORY]: richResult })

      return workspace.cli("findings", HISTORY)
    }
  },
  { command: "findings", label: "結果ファイルが無い", exitCode: 1, run: (workspace) => workspace.cli("findings", NO_FILE) },
  { command: "findings", label: "引数が無い", exitCode: 2, run: (workspace) => workspace.cli("findings") },
  {
    command: "table",
    label: "指摘の一覧をCSVに書き出す",
    exitCode: 0,
    run: async (workspace) => {
      await workspace.write({ [HISTORY]: REVIEW_BOARD_RESULT })

      return workspace.cli("table", "--output", "out/review.csv", HISTORY)
    }
  },
  {
    command: "table",
    label: "結果ファイルが無い",
    exitCode: 1,
    run: (workspace) => workspace.cli("table", "--output", "out/review.csv", NO_FILE)
  },
  { command: "table", label: "--outputが無い", exitCode: 2, run: (workspace) => workspace.cli("table", HISTORY) },
  {
    command: "reply",
    label: "指摘に返信して完了にする",
    exitCode: 0,
    run: (workspace) => agentReply(workspace, "completed", "直した。")
  },
  {
    command: "reply",
    label: "エージェントが予定なしにしようとする",
    exitCode: 1,
    run: (workspace) => agentReply(workspace, "not_planned", "不要")
  },
  { command: "reply", label: "引数が無い", exitCode: 2, run: (workspace) => workspace.cli("reply") },
  {
    command: "review-board",
    label: "指摘をレビュー依頼に投稿する",
    exitCode: 0,
    run: async (workspace) => {
      fakeReviewBoard()
      await workspace.write({ [HISTORY]: REVIEW_BOARD_RESULT })

      return workspace.cli("review-board", "--server", SERVER, "--review-request", "5", HISTORY)
    }
  },
  {
    command: "review-board",
    label: "レビュー依頼に差分が無い",
    exitCode: 1,
    run: async (workspace) => {
      fakeReviewBoard(new Map())
      await workspace.write({ [HISTORY]: REVIEW_BOARD_RESULT })

      return workspace.cli("review-board", "--server", SERVER, "--review-request", "5", HISTORY)
    }
  },
  { command: "review-board", label: "--serverが無い", exitCode: 2, run: (workspace) => workspace.cli("review-board", HISTORY) }
]
