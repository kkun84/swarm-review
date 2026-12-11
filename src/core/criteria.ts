export const criterionId = (relativePath: string): string => relativePath.replace(/\.md$/iu, "")

export const criterionName = (markdown: string, id: string): string => {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "")
  const heading = /^#{1,6}[ \t]+(.+?)[ \t#]*$/mu.exec(body)
  return heading?.[1]?.trim() ?? id
}

export const findingsFileName = (id: string): string => `${id.replaceAll("/", "__")}.json`

export const isCriteriaFile = (path: string): boolean => /\.md$/iu.test(path)
