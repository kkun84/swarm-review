import * as vscode from "vscode"
import { criteriaOf, criterionOf, type Criterion, type DiffPair, type DiffSide, type ReviewRun } from "../../../core/review-run.ts"
import { joinPath } from "../../../core/paths.ts"
import { workspaceFileOf } from "../../../core/replies.ts"
import { pairView } from "../../../core/run-view.ts"

export const SCHEME = "reviewdesk"

type Segment = DiffSide | "files" | "criteria"

const SEGMENTS: ReadonlyArray<string> = ["files", "before", "after", "criteria"] satisfies ReadonlyArray<Segment>

const isSegment = (name: string): name is Segment => SEGMENTS.includes(name)

interface FileLocation {
  readonly segment: Segment
  readonly path: string
}

export type DocumentRef =
  | { readonly kind: "root"; readonly source: string }
  | ({ readonly kind: "file"; readonly source: string } & FileLocation)

const encoder = new TextEncoder()

const decoder = new TextDecoder()

const HEX_BYTES = /^(?:[0-9a-f]{2})+$/u

const encodeSource = (source: string): string => Array.from(encoder.encode(source), (byte) => byte.toString(16).padStart(2, "0")).join("")

const decodeSource = (authority: string): string | undefined =>
  HEX_BYTES.test(authority)
    ? decoder.decode(Uint8Array.from(authority.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16)))
    : undefined

export const fileUri = (source: string, location: FileLocation): vscode.Uri =>
  vscode.Uri.from({ scheme: SCHEME, authority: encodeSource(source), path: `/${location.segment}/${location.path}` })

export const parseDocumentUri = (uri: vscode.Uri): DocumentRef | undefined => {
  const source = uri.scheme === SCHEME ? decodeSource(uri.authority) : undefined
  const [first, ...rest] = uri.path.split("/").slice(1)

  if (source === undefined) return undefined

  if (first === undefined || first === "") return { kind: "root", source }

  return isSegment(first) ? { kind: "file", source, segment: first, path: rest.join("/") } : undefined
}

export const artifactLocation = (run: ReviewRun, at: number): FileLocation | undefined => {
  const artifact = run.artifacts[at]

  return artifact === undefined ? undefined : { segment: artifact.side ?? "files", path: artifact.path }
}

interface PairLocations {
  readonly before: FileLocation
  readonly after: FileLocation
}

export const pairLocations = (run: ReviewRun, pair: DiffPair): PairLocations => {
  const { before, after } = pairView(run, pair)

  return { before: { segment: "before", path: before.path }, after: { segment: "after", path: after.path } }
}

const isEmptySide = (run: ReviewRun, location: FileLocation): boolean => {
  const side = location.segment

  return (
    run.kind === "diff" &&
    (side === "before" || side === "after") &&
    run.diff.pairs.some((pair) => pair[side] === null && pairLocations(run, pair)[side].path === location.path)
  )
}

const locationIndexCache = new WeakMap<ReviewRun, ReadonlyMap<string, number>>()

const locationIndexOf = (run: ReviewRun): ReadonlyMap<string, number> => {
  const cached = locationIndexCache.get(run)

  if (cached !== undefined) return cached

  const index = new Map<string, number>()

  for (const [at, artifact] of run.artifacts.entries()) {
    const key = `${artifact.side ?? "files"}\u0000${artifact.path}`

    if (!index.has(key)) index.set(key, at)
  }

  locationIndexCache.set(run, index)

  return index
}

export const resolveLocation = (run: ReviewRun, location: FileLocation): number | null | undefined => {
  const at = locationIndexOf(run).get(`${location.segment}\u0000${location.path}`)

  if (at !== undefined) return at

  return isEmptySide(run, location) ? null : undefined
}

export const workspacePathOf = (run: ReviewRun, location: FileLocation): string | undefined => {
  if (location.segment === "criteria") {
    return run.criteria === undefined || resolveCriterion(run, location) === undefined
      ? undefined
      : joinPath(run.criteria.folder, location.path)
  }

  return location.segment === "files" || location.segment === "after" ? workspaceFileOf(run, location.path) : undefined
}

export const criterionLocation = (ruleId: string): FileLocation => ({ segment: "criteria", path: `${ruleId}.md` })

const MARKDOWN = ".md"

export const resolveCriterion = (run: ReviewRun, location: FileLocation): Criterion | undefined =>
  location.segment === "criteria" && location.path.endsWith(MARKDOWN)
    ? criterionOf(run, location.path.slice(0, -MARKDOWN.length))
    : undefined

export const runLocations = (run: ReviewRun): ReadonlyArray<FileLocation> => [
  ...criteriaOf(run).map((criterion) => criterionLocation(criterion.rule.id)),
  ...run.artifacts.flatMap((_, at) => {
    const location = artifactLocation(run, at)

    return location === undefined ? [] : [location]
  }),
  ...(run.kind === "diff"
    ? run.diff.pairs.flatMap((pair) => {
        const { before, after } = pairLocations(run, pair)

        return [...(pair.before === null ? [before] : []), ...(pair.after === null ? [after] : [])]
      })
    : [])
]
