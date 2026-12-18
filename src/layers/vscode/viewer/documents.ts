import * as vscode from "vscode"
import { Effect } from "effect"
import type { ReviewRun } from "../../../core/review-run.ts"
import { criterionFileOf, criterionFileText } from "../../../core/front-matter.ts"
import { artifactContents } from "../../../core/run-view.ts"
import { parseDocumentUri, resolveCriterion, resolveLocation, runLocations, SCHEME, type DocumentRef } from "./document-uri.ts"
import { findingComments, type FindingComments } from "./finding-comments.ts"
import { overviewEditor } from "./overview-editor.ts"
import { loadResultUri } from "./result-uri.ts"
import type { RunCache } from "./run-cache.ts"

type Node =
  | { readonly type: vscode.FileType.File; readonly contents: string }
  | { readonly type: vscode.FileType.Directory; readonly entries: ReadonlyArray<[string, vscode.FileType]> }

const file = (contents: string): Node => ({ type: vscode.FileType.File, contents })

const directory = (entries: ReadonlyArray<[string, vscode.FileType]>): Node => ({ type: vscode.FileType.Directory, entries })

const childrenUnder = (paths: ReadonlyArray<string>, prefix: string): ReadonlyArray<[string, vscode.FileType]> => {
  const start = prefix === "" ? "" : `${prefix}/`
  const children = new Map<string, vscode.FileType>()

  for (const path of paths) {
    if (!path.startsWith(start)) continue

    const [name = "", ...rest] = path.slice(start.length).split("/")
    children.set(name, rest.length === 0 ? vscode.FileType.File : vscode.FileType.Directory)
  }

  return [...children]
}

const runPaths = (run: ReviewRun): ReadonlyArray<string> => runLocations(run).map((location) => `${location.segment}/${location.path}`)

const fileNode = (run: ReviewRun, ref: Extract<DocumentRef, { kind: "file" }>): Node | undefined => {
  const criterion = resolveCriterion(run, ref)

  if (criterion !== undefined) return file(criterionFileText(criterionFileOf(criterion)))

  const at = resolveLocation(run, ref)

  if (at !== undefined) return file(artifactContents(run, at))

  const entries = childrenUnder(runPaths(run), [ref.segment, ...(ref.path === "" ? [] : [ref.path])].join("/"))

  return entries.length === 0 ? undefined : directory(entries)
}

const ensureRun = async (cache: RunCache, source: string): Promise<ReviewRun | undefined> => {
  if (cache.entry(source) === undefined) {
    await Effect.runPromise(loadResultUri(vscode.Uri.parse(source), cache, true))
  }

  return cache.run(source)
}

interface LocatedNode {
  readonly node: Node
  readonly run: ReviewRun
}

const nodeOf = async (cache: RunCache, ref: DocumentRef): Promise<LocatedNode | undefined> => {
  const run = await ensureRun(cache, ref.source)

  if (run === undefined) return undefined

  const node = ref.kind === "root" ? directory(childrenUnder(runPaths(run), "")) : fileNode(run, ref)

  return node === undefined ? undefined : { node, run }
}

const encoder = new TextEncoder()

const readOnly = (uri: vscode.Uri): never => {
  throw vscode.FileSystemError.NoPermissions(uri)
}

interface ReviewDocuments {
  readonly disposable: vscode.Disposable
  readonly comments: FindingComments
}

const collectChanged = (cache: RunCache, shownRuns: Map<string, ReviewRun | undefined>): Array<vscode.FileChangeEvent> => {
  const events: Array<vscode.FileChangeEvent> = []
  const openKeys = new Set<string>()

  for (const document of vscode.workspace.textDocuments) {
    if (document.uri.scheme !== SCHEME) continue

    const key = document.uri.toString()
    openKeys.add(key)
    const ref = parseDocumentUri(document.uri)
    const current = ref === undefined ? undefined : cache.run(ref.source)

    if (shownRuns.has(key) && shownRuns.get(key) === current) continue

    shownRuns.set(key, current)
    events.push({ type: vscode.FileChangeType.Changed, uri: document.uri })
  }

  for (const key of shownRuns.keys()) {
    if (!openKeys.has(key)) shownRuns.delete(key)
  }

  return events
}

export const reviewDocuments = (cache: RunCache): ReviewDocuments => {
  const comments = findingComments(cache)
  const changed = new vscode.EventEmitter<Array<vscode.FileChangeEvent>>()
  const shownRuns = new Map<string, ReviewRun | undefined>()
  let stamp = Date.now()

  const subscription = cache.onDidChange(() => {
    const events = collectChanged(cache, shownRuns)

    if (events.length > 0) {
      stamp = Date.now()
      changed.fire(events)
    }
  })

  const lookup = async (uri: vscode.Uri): Promise<LocatedNode> => {
    const ref = parseDocumentUri(uri)
    const found = ref === undefined ? undefined : await nodeOf(cache, ref)

    if (found === undefined) throw vscode.FileSystemError.FileNotFound(uri)

    return found
  }

  const provider: vscode.FileSystemProvider = {
    onDidChangeFile: changed.event,
    watch: () => vscode.Disposable.from(),
    stat: async (uri) => {
      const { node } = await lookup(uri)

      return {
        type: node.type,
        ctime: stamp,
        mtime: stamp,
        size: node.type === vscode.FileType.File ? Buffer.byteLength(node.contents, "utf8") : 0,
        permissions: vscode.FilePermission.Readonly
      }
    },
    readDirectory: async (uri) => {
      const { node } = await lookup(uri)

      if (node.type !== vscode.FileType.Directory) throw vscode.FileSystemError.FileNotADirectory(uri)

      return [...node.entries]
    },
    readFile: async (uri) => {
      let current = await lookup(uri)

      if (current.node.type !== vscode.FileType.File) throw vscode.FileSystemError.FileIsADirectory(uri)

      await comments.prepare(uri)
      const ref = parseDocumentUri(uri)

      if (ref !== undefined && cache.run(ref.source) !== current.run) {
        current = await lookup(uri)

        if (current.node.type !== vscode.FileType.File) throw vscode.FileSystemError.FileIsADirectory(uri)
      }

      shownRuns.set(uri.toString(), current.run)

      return encoder.encode(current.node.contents)
    },
    createDirectory: readOnly,
    writeFile: readOnly,
    delete: readOnly,
    rename: readOnly
  }

  return {
    disposable: vscode.Disposable.from(
      vscode.workspace.registerFileSystemProvider(SCHEME, provider, { isCaseSensitive: true, isReadonly: true }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        if (document.uri.scheme === SCHEME) shownRuns.delete(document.uri.toString())
      }),
      overviewEditor(cache),
      subscription,
      changed,
      comments.disposable
    ),
    comments
  }
}
