export const criterionId = (relativePath: string): string => relativePath.replace(/\.md$/iu, "")

const FENCE = /^ {0,3}(?:`{3,}|~{3,})/u
const HEADING = /^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u

export const criterionName = (markdown: string, id: string): string => {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "")
  let fenced = false
  for (const line of body.split(/\r?\n/u)) {
    if (FENCE.test(line)) {
      fenced = !fenced
    } else if (!fenced) {
      const heading = HEADING.exec(line)?.[1]?.trim()
      if (heading !== undefined && heading !== "") {
        return heading
      }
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
