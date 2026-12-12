# lintの設定と、その経緯

この雛形のlintの設定のうち、既定から変えたものと、その理由を記録します。カスタムlintの経緯は、各ルールのREADME.mdにあります。

- [ja-space](../scripts/lint/ja-space/README.md)
- [no-suppress](../scripts/lint/no-suppress/README.md)
- [no-comments](../scripts/lint/no-comments/README.md)
- [pnpm-policy](../scripts/lint/pnpm-policy/README.md)
- [errors-as-values](../scripts/lint/errors-as-values/README.md)

設定を変えるときは、ここに理由を書き足します。lintに掛かる書き方を別の書き方で避けるのではなく、設定を変えるべきかをここで判断します。

## oxlint（[.oxlintrc.json](../.oxlintrc.json)）

### `typescript/prefer-readonly-parameter-types`: off

VS CodeやEffectの型は読み取り専用ではないため、この規則を満たすには、`vscode.ExtensionContext`の代わりの独自型や、層を作る関数を余計に作る必要があります。回り道のコードを生むだけなので、規則を外しました。

### `no-underscore-dangle`: `_tag`と`_meta`を許す

Effectのタグ付きの型は`_tag`で判別するので、この名前は避けられません。許さないと、`notice["_tag"]`のように角括弧で書いて規則を避けるコードが生まれます。

### `dot-notation`: error

上の角括弧の書き方を、規則で塞ぎました。名前が規則に掛かるなら、角括弧で避けるのではなく、設定で許すかどうかを決めます。

### `no-restricted-properties`: `src/core`と`src/services`で`Date.now`と`Math.random`を禁止

時刻と乱数をテストで固定できるように、時刻はEffectの`Clock`から、乱数は`ports.ts`の`Entropy`から取ります。以前は`AGENTS.md`の文章だけで求めていたので、規則で強制しました。

### `no-restricted-properties`: `src/core`と`src/services`で、型付きのエラーを握りつぶすEffectの関数を禁止

`Effect.catch`、`catchCause`、`catchDefect`、`ignore`、`ignoreCause`、`orElseSucceed`、`orDie`、`option`、`result`、`exit`を禁止します。サービスの関数はエラーをそのまま返し、利用者への通知に変えるのは`src/entrypoints/shared/commands.ts`だけにするためです。別のエラーや値に移す時は、`catchTag`で種類を名指しします。テストでは`Effect.exit`で失敗を確かめるので、テストファイルには掛けません。以前は`AGENTS.md`の文章だけで求めていました。

### `no-restricted-imports`: テストで`@tanstack/oracles`の`oracleProperty`を直接使うことを禁止

法則には、わざと間違えた答えを拒むことを確かめる`calibrations`が要ります。`@tanstack/oracles`では省略できるので、`src/layers/test/oracles.ts`に`calibrations`を必須の引数にした`oracleProperty`を置き、テストはそちらを使うようにしました。以前は`AGENTS.md`の文章だけで求めていました。

### `no-restricted-properties`: `src`で`JSON.parse`を禁止(`core/json-reader.ts`を除く)

外から入るJSONは、使う前に解析して型の付いた値にします。`core`と`services`では`json-reader.ts`の読み取り関数で、`layers`と`entrypoints`ではEffectの`Schema.fromJsonString`で読みます。`JSON.parse`の結果を手で確かめる書き方を塞ぐためです。テストは作った値を読み戻すので、掛けません。

### `no-restricted-imports`: `src/core`で`effect`から読めるものを限る

`core`を純粋な関数だけに保つため、`effect`から読めるのを、値を扱う`Array`、`Order`、`Option`、`Predicate`、`Result`だけにしました。`Effect`、`Context`、`Layer`のような、外とのやりとりや手順を組むものは`services`に置きます。`Schema`も読めません。`core`の読み取りは`json-reader.ts`で行い、誤りの場所を日本語の理由で返すためです。

### `typescript/consistent-type-assertions`: `src`で`as`を禁止

`as`で型を決め付けると、解析しないまま正しい値として扱えてしまいます。値は型ガードや読み取り関数で絞ります。`as const`は禁止されません。テストでは掛けません。

### `ignorePatterns`: `examples`

`examples/`は、レビューを試すためのサンプルで、問題をわざと入れてあります(`as`による決め付け、`await`の無いPromiseなど)。このリポジトリのコードではないので、oxlintでは検査しません。同じ理由で、fallowの`ignorePatterns`とno-commentsの対象からも外しています。Markdownは、他の文書と同じく、rumdl、oxfmt、ja-spaceで検査します。

## fallow（[.fallowrc.json](../.fallowrc.json)）

### `ignorePatterns`: `examples/**`

oxlintの`ignorePatterns`の`examples`と同じ理由です。サンプルはどこからも読まれないので、外さないと未使用のファイルとして報告されます。

### `ignoreDependencies`

`@effect/language-service`と`@effect/tsgo`だけを入れています。前者はtsconfigのプラグイン、後者は`scripts/typecheck.ts`が実行ファイルとして呼ぶので、importの解析では使用を検出できません。

ここに依存を足すと未使用の依存を見逃すので、importで検出できないものだけを入れます。

### `duplicates.ignore`: テストファイル

テストは、前提を揃えるために似た準備を並べます。共通化すると、個々のテストが何を確かめているかが読みにくくなるので、重複の検出から外しました。

### `boundaries`: 単体テストから`layers-node`を読むことを許す

スキルの書き出しスクリプトは、`layers/node`の`FileStore`と引数の解析を通って動きます。作業ディレクトリの外を指すパスの拒否、シンボリックリンクの扱い、引数の誤りをJSONで返すことは、実際のファイルシステムとこの層の組み合わせでしか確かめられません。テストは対象の隣に置くので、`src/layers/node`のテストが同じ層を読めるようにしました。`layers-vscode`は本物のVS Codeが要るので、引き続きE2Eで確かめます。

## 型検査

型検査は`tsc`ではなく`@effect/tsgo`で行います。`tsc`はEffectの診断（エラー型にbrandが無い、など）を出さないので、`tsc`が通っても`pnpm typecheck`で落ちることがあります。

## アーキテクチャの規則（[architecture.rules.json](../architecture.rules.json)）

`ARCH-EXTERNAL-001`は`src/core`から外部パッケージを使うことを禁じます。`src/core`のテストはvitestを使うので、テストファイルは除外しました。
