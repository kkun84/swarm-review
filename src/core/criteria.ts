/**
 * レビュー観点のMarkdownファイル。
 */

/** 観点ファイルの相対パスから拡張子を除いたものをIDにする。 */
export const criterionId = (relativePath: string): string => relativePath.replace(/\.md$/iu, "")

/** 最初のATX見出しを表示名にする。見出しが無ければIDを使う。 */
export const criterionName = (markdown: string, id: string): string => {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "")
  const heading = /^#{1,6}[ \t]+(.+?)[ \t#]*$/mu.exec(body)
  return heading?.[1]?.trim() ?? id
}

/** 指摘ファイルの名前。IDの`/`はファイル名に使えないので`__`にする。 */
export const findingsFileName = (id: string): string => `${id.replaceAll("/", "__")}.json`

export const isCriteriaFile = (path: string): boolean => /\.md$/iu.test(path)
