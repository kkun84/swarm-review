# lintの設定と、その経緯

この雛形のlintの設定のうち、既定から変えたものと、その理由を記録します。カスタムlintの経緯は、各ルールのREADME.mdにあります。

- [ja-space](../scripts/lint/ja-space/README.md)
- [no-suppress](../scripts/lint/no-suppress/README.md)
- [no-comments](../scripts/lint/no-comments/README.md)
- [pnpm-policy](../scripts/lint/pnpm-policy/README.md)
- [errors-as-values](../scripts/lint/errors-as-values/README.md)
- [require-catch-binding](../scripts/lint/require-catch-binding/README.md)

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

`src/layers`と`src/entrypoints`にも同じ禁止を掛け、`src/entrypoints/shared/commands.ts`では、使っている`catchCause`だけを許しています。`AGENTS.md`の「型付きのエラーを利用者への通知に変えるのは`commands.ts`だけ」という決まりに近づけるためです。ただし、`catchTag`で受けて通知を出す書き方や、`effect/Effect`から関数を直に読む書き方は止められないので、この決まりは`AGENTS.md`の文章にも残しています。

### `src`で外との通信、`process.env`、同期のファイル操作を禁止

`no-restricted-globals`で`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`を、fallowの`architecture.rules.json`(ARCH-NETWORK-001)で`node:http`などの通信のモジュールを、`node/no-process-env`で`process.env`を、`node/no-sync`で`readFileSync`などを、`src`で禁じます。この拡張機能は外と通信せず、設定はVS Codeの設定から、ファイルは`FileStore`から非同期に読みます。エージェントが手近な書き方で、この設計を迂回しないようにしました。`scripts`と`e2e`は、手元とCIで動く道具なので掛けません。`globalThis.fetch`や`const { env } = process`のように、名前を直に書かない形は止まりません。

### 抜け道と書き方の規則

`typescript/no-explicit-any`、`no-empty`、`typescript/no-empty-function`、`complexity`(上限15)、`unicorn/filename-case`(ケバブケース)、`import/no-default-export`を有効にしました。どれも、有効にした時点で違反はありませんでした。`vitest.config.ts`、`playwright.config.ts`、Playwrightの`globalSetup`は、道具が既定のexportを求めるので、名指しで`import/no-default-export`から外します。`new Function`は、既存の`typescript/no-implied-eval`が止めるので、`no-new-func`は足していません。

次の規則は入れていません。

- `unicorn/throw-new-error`: Effectの`Schema.TaggedError`のクラスの宣言を誤って違反にするため
- テストを飛ばす時にIssueの参照を求める規則: vitestの`no-disabled-tests`と`no-focused-tests`がテストを飛ばすこと自体を止めます。Playwrightの`test.fixme`には理由の文を必須の引数として書いています
- 外部のクライアントの直接の生成を禁じて共通のラッパーに寄せる規則、並列数の上限、エラーの分類: この拡張機能は外と通信しません。並列数は`Effect.forEach`の`concurrency`で、エラーの分類はEffectの型付きのエラーで扱います

### `no-restricted-imports`: テストで`@tanstack/oracles`の`oracleProperty`を直接使うことを禁止

法則には、わざと間違えた答えを拒むことを確かめる`calibrations`が要ります。`@tanstack/oracles`では省略できるので、`src/layers/test/oracles.ts`に`calibrations`を必須の引数にした`oracleProperty`を置き、テストはそちらを使うようにしました。以前は`AGENTS.md`の文章だけで求めていました。

### `no-restricted-properties`: `src`で`JSON.parse`を禁止(`core/json-reader.ts`を除く)

外から入るJSONは、使う前に解析して型の付いた値にします。`core`と`services`では`json-reader.ts`の読み取り関数で、`layers`と`entrypoints`ではEffectの`Schema.fromJsonString`で読みます。`JSON.parse`の結果を手で確かめる書き方を塞ぐためです。テストは作った値を読み戻すので、掛けません。

### `no-restricted-imports`: `src/core`で`effect`から読めるものを限る

`core`を純粋な関数だけに保つため、`effect`から読めるのを、値を扱う`Array`、`Order`、`Option`、`Predicate`、`Result`だけにしました。`Effect`、`Context`、`Layer`のような、外とのやりとりや手順を組むものは`services`に置きます。`Schema`も読めません。`core`の読み取りは`json-reader.ts`で行い、誤りの場所を日本語の理由で返すためです。

### `typescript/consistent-type-assertions`: `src`で`as`を禁止

`as`で型を決め付けると、解析しないまま正しい値として扱えてしまいます。値は型ガードや読み取り関数で絞ります。`as const`は禁止されません。テストでは掛けません。

### `vitest`プラグイン

テストの書き方の誤りを止めるために入れました。`no-standalone-expect`は、`@effect/vitest`の`it.effect`と`it.effect.each`もテストの本体として扱うよう設定しています。

`no-conditional-in-test`は、テストの中の`if`、三項演算子、`&&`を禁じます。条件の片側にしかアサーションが無いと、条件が外れた時に何も確かめずに成功するためです。値の型を絞る時は、vitestの`assert`を使います。

### `typescript/no-unnecessary-condition`: error

型の上で常に同じ結果になる条件と、不要な`?.`を禁じます。読み手に、起こらない場合を考えさせないためです。

### `ignorePatterns`: `examples`

`examples/`は、レビューを試すためのサンプルで、問題をわざと入れてあります(`as`による決め付け、`await`の無いPromiseなど)。このリポジトリのコードではないので、oxlintでは検査しません。同じ理由で、fallowの`ignorePatterns`とno-commentsの対象からも外しています。Markdownは、他の文書と同じく、rumdl、oxfmt、ja-spaceで検査します。

### anti-slopのJSプラグイン

[anti-slop](https://github.com/dmmulroy/anti-slop)のルールを`jsPlugins`で読み込みます。上流はnpmにパッケージを公開していないので、ソースを[tools/oxlint/anti-slop](../tools/oxlint/anti-slop/UPSTREAM.md)に写して使います。汎用のルール(`anti-slop/`)と、Effect用のルール(`anti-slop-effect/`)の両方を読み込み、下の3つを除いて全部をerrorにしています。`oxc/no-accumulating-spread`も、上流の推奨に合わせてerrorにしました。

入れた時点で、既存のコードに856件の違反がありました。

- `require-readable-spacing`の678件は、空行を足す自動修正で直しました
- 106件は、型の付いた読み取りや名前の付いた型に書き換えて直しました。JSONの読み取りをEffectの`Schema`に変える、`_tag`を持つオブジェクトをエラーのクラスで作る、`filter`と`map`を`flatMap`にまとめる、などです
- 残りの72件は、下の3つの設定で外しました

#### `anti-slop/require-safety-comment-for-type-assertion`: off

型の決め付けのたびに、理由を書いたコメントを求める規則です。このリポジトリはTypeScriptとJavaScriptにコメントを書かないと決めている([no-comments](../scripts/lint/no-comments/README.md))ので、両方を満たせません。`src`では`as`そのものを禁じています。入れた時点の違反は0件でした。

#### `anti-slop/no-conditional-empty-object-spread`: off

`...(x === undefined ? {} : { x })`の形を禁じる規則です。tsconfigの`exactOptionalPropertyTypes`により、省略できるプロパティに`undefined`を入れられないので、値が無い時はキーごと省く必要があり、この形はそのための書き方です。入れた時点で14件ありました。

#### 型の無いJSONとYAMLを読む関数で、`unknown`と`typeof`の規則を外す

`src/core/json-reader.ts`、`parse-run.ts`、`manifest.ts`、`findings.ts`と、そのテストの`parse-run.test.ts`と`manifest.test.ts`、`scripts/lint/pnpm-policy/rule.ts`で、`no-unknown-parameters`、`no-unknown-returns`、`no-runtime-typeof`、`no-unsafe-dictionary-type`を外しました。入れた時点で58件ありました。

これらは、型の無い入力を`unknown`で受け、`typeof`で確かめながら型の付いた値に変える関数です。`src/core`はEffectの`Schema`を読めないので、手書きで読む形を[docs/design.md](design.md)で決めています。`pnpm-policy`は、YAMLの設定を同じ形で読みます。読み取りの関数の外で`unknown`を受け渡す書き方は、引き続きこれらの規則で禁じます。

### `import/no-default-export`: `*.tear.ts`で外す

tearのモデルテストは、`test()`の結果をファイルの既定のexportにする決まりなので、`src/**/*.tear.ts`ではこの規則を外しました。

### `ignorePatterns`: `tools/oxlint/anti-slop`

上流との差分を比べられるよう、写したanti-slopは書き換えません。このリポジトリの書き方で検査すると直すことになるので、oxlintでは検査しません。同じ理由で、oxfmtとfallowの`ignorePatterns`と、`scripts/lint/`の検査(ja-space、no-suppress、no-commentsなど)の対象からも外しています。

## fallow（[.fallowrc.json](../.fallowrc.json)）

### `ignorePatterns`: `examples/**`

oxlintの`ignorePatterns`の`examples`と同じ理由です。サンプルはどこからも読まれないので、外さないと未使用のファイルとして報告されます。

### `ignoreDependencies`

`@effect/language-service`、`@effect/tsgo`、`@oxlint/plugins`だけを入れています。1つ目はtsconfigのプラグイン、2つ目は`scripts/typecheck.ts`が実行ファイルとして呼びます。3つ目は、`.oxlintrc.json`の`jsPlugins`が読み込むanti-slopのルールが使います。どれもimportの解析では使用を検出できません。

ここに依存を足すと未使用の依存を見逃すので、importで検出できないものだけを入れます。

### `duplicates.ignore`: テストファイル

テストは、前提を揃えるために似た準備を並べます。共通化すると、個々のテストが何を確かめているかが読みにくくなるので、重複の検出から外しました。

### `ignorePatterns`と`supportEntry`: anti-slopとtearのモデルテスト

写したanti-slopは`ignorePatterns`で外しました。理由はoxlintの`ignorePatterns`と同じです。tearのモデルテスト(`src/**/*.tear.ts`)は`tear test`から読まれるので、単体テストと同じく`supportEntry`に入れました。

### `boundaries`: tearのモデルテスト

モデルテストは`model-tests`という区域に分け、`core`、`services`、`layers-test`、`layers-vscode`を読めるようにしました。VS Codeの層のうち、`vscode`を読まない部品(`viewer/run-cache.ts`など)を、テスト用の`FileStore`と組み合わせて動かすためです。`vscode`を読む部品はモデルテストからは動かせないので、引き続きE2Eで確かめます。

### `boundaries`: 単体テストから`layers-node`を読むことを許す

スキルの書き出しスクリプトは、`layers/node`の`FileStore`と引数の解析を通って動きます。作業ディレクトリの外を指すパスの拒否、シンボリックリンクの扱い、引数の誤りをJSONで返すことは、実際のファイルシステムとこの層の組み合わせでしか確かめられません。テストは対象の隣に置くので、`src/layers/node`のテストが同じ層を読めるようにしました。`layers-vscode`は本物のVS Codeが要るので、引き続きE2Eで確かめます。

## 型検査

型検査は`tsc`ではなく`@effect/tsgo`で行います。`tsc`はEffectの診断（エラー型にbrandが無い、など）を出さないので、`tsc`が通っても`pnpm typecheck`で落ちることがあります。

### 既定で無効なEffectの診断を有効にする

[tsconfig.json](../tsconfig.json)の`diagnosticSeverity`で、既定で無効な診断のうち、次のものを有効にしています。

- `deterministicKeys`: サービスの識別子を、ファイルの場所とクラス名から決まる名前にそろえる
- `globalDateInEffect`: Effectの中では、日時を`new Date`ではなく`DateTime`で扱う
- 有効にした時点で違反が無かった診断。`anyUnknownInErrorContext`、`effectTryWithoutCatch`、`strictBooleanExpressions`、`unsafeEffectTypeAssertion`などで、今後の違反を止めるために有効にしています

次の診断は有効にしていません。

- `preferEffectArray`、`preferEffectString`、`preferEffectRecord`: 標準のメソッドで足りる所まで、Effectのものに変えさせるため
- `globalJson`、`globalDate`、`nodeBuiltinImport`、`asyncFunction`、`processEnv`、`globalConsole`、`globalTimers`、`schemaSync`: `JSON.parse`は別の規則で禁じ、時刻はすでに`Clock`から取っています。残りは、Effectを使わない層とスクリプトでの書き方を禁じるためです
- `strictEffectProvide`、`newSchemaClass`、`missingPipeableSignature`、`yieldInCallArgument`、`missedPipeableOpportunity`: テストでの`Effect.provide`や、書き方の好みを禁じるため
- `unstableApiUsage`、`experimentalApiUsage`: Effect v4の安定していないAPIを使っているため
- `preferBarrelImport`、`preferNamespaceImport`: 対象のパッケージを設定しないと働かないため

## アーキテクチャの規則（[architecture.rules.json](../architecture.rules.json)）

`ARCH-EXTERNAL-001`は`src/core`から外部パッケージを使うことを禁じます。`src/core`のテストはvitestを使うので、テストファイルは除外しました。
