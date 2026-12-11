/**
 * TanStack Oraclesのドライバーで使う道具。テストからだけ読み込む。
 */

/**
 * 本番のコードを呼んだ結果を記録する。例外を投げたら、その文を結果として記録する。
 * 例外で止まった変異も、法則の比較で見分けられるようにするため。
 */
export const observeOutcome = (observe: (checkpoint: string, value: unknown) => void, checkpoint: string, run: () => unknown): void => {
  try {
    observe(checkpoint, run())
  } catch (error) {
    observe(checkpoint, { threw: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
  }
}
