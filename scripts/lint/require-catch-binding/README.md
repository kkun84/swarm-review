# require-catch-binding

エラーを受けない`catch`を検査します。

- 対象: `src`、`scripts`、`e2e`の`.ts`
- 実行: `node scripts/lint/require-catch-binding/cli.ts`
- 実装: [rule.ts](./rule.ts)、[cli.ts](./cli.ts)

`catch`は、`catch (error)`か`catch ({ message })`のようにエラーを受け取る形だけを書けます。受け取ったエラーを使わないと、oxlintの`no-unused-vars`が止めます。2つを合わせて、受けたエラーを使わない`catch`を止めます。構文解析に失敗したファイルは違反にします。

`promise.catch(() => 0)`、`.then(ok, () => 0)`、`Effect.try`の`catch`のような、関数で受ける形は対象外です。

## 経緯

- `catch`で失敗を受けて既定の値を返すと、失敗が無かったかのように進み、原因が分からなくなります。エージェントが例外を黙らせる時によく使う書き方なので、検査を足しました。
- `no-unused-vars`は`catch (error)`の`error`を使っていない時には止めますが、エラーを受けない`catch { return 0 }`は止めません。`no-empty`は空の`catch {}`しか止めません。この隙間を埋めるために自作しました。
- 最初は、受けた名前が`catch`の中に現れるかを名前で照合していました。プロパティ名、別の束縛、型名でも使ったと数えてしまい、分割代入の引数は必ず違反にしていたので、エラーを受けるかだけを見る形に絞り、使っているかの判定は`no-unused-vars`に任せました。
