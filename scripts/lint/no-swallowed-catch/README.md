# no-swallowed-catch

`catch`で受けたエラーを捨てていないかを検査します。

- 対象: `src`、`scripts`、`e2e`の`.ts`
- 実行: `node scripts/lint/no-swallowed-catch/cli.ts`
- 実装: [rule.ts](./rule.ts)、[cli.ts](./cli.ts)

`catch`は、受けたエラーを使う時だけ書けます。扱える種類だけを調べて扱い、それ以外は投げ直すか、理由に含めて返します。エラーを受けない`catch {}`と、受けたエラーを一度も使わない`catch (error)`を違反にします。構文の検出はoxc-parserの構文解析で行い、構文解析に失敗したファイルは違反にします。

## 経緯

- `catch`で失敗を受けて既定の値を返すと、失敗が無かったかのように進み、原因が分からなくなります。エージェントが例外を黙らせる時によく使う書き方なので、検査を足しました。
- 空の`catch`はoxlintの`no-empty`が止めますが、値を返すだけの`catch`は止められないので、自作しました。
