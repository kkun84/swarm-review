# errors-as-values

`src/core`と`src/services`の、テストでないTypeScriptに`throw`と`try`が無いかを検査します。

- 対象: `src/core`と`src/services`の`.ts`。`*.test.ts`は除きます
- 実行: `node scripts/lint/errors-as-values/cli.ts`
- 実装: [rule.ts](./rule.ts)、[cli.ts](./cli.ts)

失敗は例外ではなく値で返します。`core`は`Result`を、`services`は型付きのエラーで失敗する`Effect`を返します。`JSON.parse`や`TextDecoder`のように外の関数が投げる例外は、`core`では`Result.try`で、`services`では`Effect.try`で包みます。構文の検出はoxc-parserの構文解析で行い、構文解析に失敗したファイルは違反にします。

## 経緯

- 以前は、`core`の読み取り関数が例外を投げ、呼び出し側が`try`で受けて理由の文に変えていました。どの関数が投げるかが型に表れず、受け忘れると拡張機能が止まります。読み取り関数を`Result`を返す形に変え、戻らないようにこの検査を足しました。
- oxlintには`throw`文と`try`文を禁じる規則が無いので、自作しました。
