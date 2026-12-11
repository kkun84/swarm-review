export const criterionId = (relativePath: string): string => relativePath.replace(/\.md$/iu, "")

const FENCE = /^ {0,3}(`{3,}|~{3,})/u
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u
const HEADING = /^#{1,6}[ \t]+(\S.*?)(?:[ \t]+#+)?[ \t]*$/u

const closes = (fence: string, line: string): boolean => {
  const closing = CLOSING_FENCE.exec(line)?.[1]
  return closing !== undefined && closing[0] === fence[0] && closing.length >= fence.length
}

export const criterionName = (markdown: string, id: string): string => {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "")
  let fence: string | undefined
  for (const line of body.split(/\r?\n/u)) {
    if (fence !== undefined) {
      fence = closes(fence, line) ? undefined : fence
      continue
    }
    fence = FENCE.exec(line)?.[1]
    const heading = fence === undefined ? HEADING.exec(line)?.[1] : undefined
    if (heading !== undefined) {
      return heading
    }
  }
  return id
}

export const findingsFileName = (id: string): string => `${id.replaceAll("/", "__")}.json`

export const isCriteriaFile = (path: string): boolean => /\.md$/iu.test(path)

export const conflictingCriteria = (ids: ReadonlyArray<string>): ReadonlyArray<string> => {
  const keys = ids.map((id) => findingsFileName(id).toLowerCase())
  return ids.filter((_, at) => keys.indexOf(keys[at] ?? "") !== at || keys.lastIndexOf(keys[at] ?? "") !== at)
}
