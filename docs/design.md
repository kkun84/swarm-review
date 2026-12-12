# 設計

Swarm Reviewの構成と、その構成にした理由を書く。[vscode-ext-template](https://github.com/kkun84/vscode-ext-template)から作ったので、雛形に由来する決まりもここに残している。

## 目的

レビュー観点のMarkdownファイルを多数使うコードレビューを、エージェントのスキルで並列に行い、結果を保存して後から読み取り専用で見られるようにする。

- レビューはスキル(`skills/swarm-review/SKILL.md`)が行う。観点1件につきサブエージェントを1体起動し、同時に最大10体で動かす。拡張機能はLanguage Model APIを使わない
- 結果は、実行1回を1つのディレクトリにしてワークスペースに保存する。形式は[review-run-format.md](review-run-format.md)にある。拡張機能以外の道具(既存のレビュー拡張機能など)も同じ形式で書けるようにする
- 拡張機能は、スキルの配布と、結果のビューアーを受け持つ。ビューアーはレビュー時点のスナップショットを表示するので、元のファイルを編集しても指摘の位置がずれない
- desktop版とweb版の両方で動く形を標準にする。web版をやめる時は、入口とビルドを1つ消すだけで済むようにする
- テストからモックライブラリを無くす。VS Codeとの境界はEffectの層で差し替える
- 規約は、文書に書く前に、型、lint、fallowの境界検査、テストで機械的に守らせる。文書に書いた規約は守られないものとして扱う

## ディレクトリ

```text
src/
  core/          純粋な計算。effectのほかに依存しない
  services/      Context.Serviceの定義と、それを組み合わせる手順
  layers/
    vscode/      VS Code APIで書いたLive実装。desktop版とweb版の両方で動く
    node/        Node.jsの組み込みモジュールを使うLive実装。desktop版だけで使う
    test/        インメモリのTest実装
  entrypoints/
    shared/      activateの共通部分。実行環境の組み立て、ビュー、コマンドの登録
    node/        desktop版の入口
    web/         web版の入口
    cli/         スキルの書き出しスクリプトの入口
skills/
  swarm-review/  スキル。scripts/はpnpm buildが作る
e2e/
  vscode.ts      エディタの起動と後片付け
  fixtures.ts    テストに渡すフィクスチャ
  pages/         VS Codeの画面を操作するページオブジェクト
  *.spec.ts      E2Eのテスト
scripts/         ビルド、パッケージ化、自作lint
l10n/            実行時の文言の翻訳
```

## 層の向き

依存は次の向きにだけ流れる。fallowの`boundaries`と`architecture.rules.json`で検査する。

```text
entrypoints ──▶ layers ──▶ services ──▶ core
```

`core`と`services`は`vscode`にもNode.jsの組み込みモジュールにも依存させず、desktop版、web版、スキルの書き出しスクリプトで同じ実装を使う。Node.jsの組み込みモジュールは`layers/node`、`scripts`、`e2e`でだけ使う。web版だけの実装が要るようになったら`layers/web`に置く。今は無い。どの層がどこに依存してよいかの一覧は、`.fallowrc.json`の`boundaries`にある

## EffectとVS Codeのつなぎ方

`entrypoints/shared`が、`activate`の中で`ManagedRuntime`を作る。コマンドの処理はすべてこの実行環境の上で動かし、`deactivate`で`ManagedRuntime`を破棄する。破棄すると、層が`Effect.acquireRelease`で確保した出力チャネルなどの資源が逆順に解放される。

`ManagedRuntime`が持つのはロガーだけである。`FileStore`と`Settings`はワークスペースフォルダごとに違うので、処理を動かす時に`layers/vscode/workspace.ts`の`inFolder`でそのフォルダの層を渡す。

- コマンドは、ID、引数のSchema、処理のEffectを1組にした定義で登録する。`vscode.commands.registerCommand`に渡す関数は、引数をSchemaでdecodeしてから処理のEffectを実行する
- 処理が型付きのエラーで失敗したら、エラーの種類に応じた翻訳済みの文言を通知する。想定外の欠陥で失敗したら、詳細をログに残し、一般的な文言を通知する
- ログはEffectの`Logger`を、VS Codeの`LogOutputChannel`へ流す
- 時刻はEffectの`Clock`から取る。結合テストでは`TestClock`で固定できる

## 型と設計の原則

次の5つの原則を、文章ではなく型とlintで守らせる。

| 原則                                                                | 守らせるもの                                                                                                                                                                                  |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 検証せず、解析する(Parse, don't validate)                           | `JSON.parse`は`core/json-reader.ts`の外で使えない。`src`では`as`で型を決め付けられない(oxlintの`no-restricted-properties`と`consistent-type-assertions`)                                      |
| 不正な状態を表せない型にする(Make illegal states unrepresentable)   | 判別共用体の型と、tsconfigの`exactOptionalPropertyTypes`と`noUncheckedIndexedAccess`                                                                                                          |
| 誤りは値で返す(Errors as values)                                    | `core`と`services`で`throw`と`try`を使えない(`errors-as-values`)。型付きのエラーを握りつぶすEffectの関数を使えない(oxlintの`no-restricted-properties`)                                        |
| 純粋な中核と、外とやりとりする殻(Functional core, imperative shell) | `core`は`effect`から`Array`、`Order`、`Option`、`Predicate`、`Result`だけを読める(oxlintの`no-restricted-imports`)。`vscode`とNode.jsの組み込みモジュールに依存できない(fallowの`boundaries`) |
| 作り方を限った関数で値を作る(Smart constructor)                     | 道具では止めていない。判別共用体で足りない制約がある値にだけ使う                                                                                                                              |

当てはめた場所は次のとおり。

- 外から入る値: 設定値、`globalState`などの保存データ、コマンドの引数、スナップショットのURIは、EffectのSchemaでdecodeする。`results.sarif`と作業状態のJSONは、`core/json-reader.ts`の読み取り関数で読む。`core`を`Schema`に依存させずに保つためと、誤りの場所をJSONのパス(`runs[0].results[3].guid`)で日本語の理由と一緒に返し、エージェントが一度で直せるようにするためである
- 判別共用体: `ReviewRun`と`Manifest`は`kind`で、`DiffPair`は`status`で分かれる。保存形式は文書の形のまま変えず、読む時に共用体へ解析し、型で表せない組み合わせ(`added`なのに変更前のファイルがあるなど)は誤りとして返す
- 誤りの値: `core`は`Result`を返し、`services`は`Effect.fromResult`で受けて型付きのエラーに移す。複数の誤りを一度に返したい所(指摘ファイルの各指摘)では、誤りを集めてから返す。外の関数が投げる例外は`Result.try`で包む
- 中核と殻: `begin`は`services/begin-run.ts`が対象の有無を確かめ、観点を写す。`finish`は`services/finish-run.ts`が読み書きし、`core/findings.ts`と`core/diff-spec.ts`が検証をと`core/assemble.ts`がスナップショットの割り振りとまとめを決める
- 作り方を限った関数: `core/review-run.ts`の`diffPair`

## 機能の組み立て

| 部分           | 置き場所                                                   | 役割                                                                                           |
| -------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 保存形式       | `core/review-run.ts`、`core/parse-run.ts`                  | `ReviewRun`と`results.sarif`の相互変換と検証                                                   |
| 作業状態       | `core/manifest.ts`、`core/findings.ts`、`core/assemble.ts` | レビュー中の割り振りと、サブエージェントの指摘の検証とまとめ                                   |
| 始める・終える | `services/begin-run.ts`、`services/finish-run.ts`          | スキルの書き出しスクリプトの`begin`と`finish`                                                  |
| 履歴を読む     | `services/history.ts`                                      | 実行の一覧、スナップショットの読み込み、削除。読めない実行は一覧に「開けない実行」として載せる |
| ファイル       | `services/ports.ts`の`FileStore`                           | 拡張機能は`vscode.workspace.fs`、スクリプトはNode.jsの`fs`で実装する                           |
| ビューアー     | `layers/vscode/viewer`                                     | 履歴ツリー、読み取り専用の文書、コメント、差分ビュー                                           |

### スキルと書き出しスクリプト

- サブエージェントにSARIFを直接書かせると間違えやすいので、観点ごとに平らなJSON(`.work/findings/<観点>.json`)を書かせ、`finish`が検証してSARIFにまとめる。観点ごとに別のファイルなので、並列のサブエージェントが同じファイルに書くことは無い
- サブエージェントは、レビューの対象の外のファイルも読み、指摘を付けられる。対象は何を中心に見てほしいかを表すだけで、読める範囲を限らない。そのため`begin`はスナップショットを取らず、`finish`が指摘の付いたファイルだけを読んで取る。レビュー中に作業ツリーを編集すると位置がずれるが、編集しない前提にして、ずれを検出する仕組みは持たない
- 差分のレビューでは、何と何を比べるか、比べる状態をどう取り出すか、どのファイルが変わったかを、エージェントがGitやSVNで決める。スクリプトは差分を計算せず、道具の判定を書いた`.work/diff.json`を検証するだけにする。名前の変更やコピーを道具の判定どおりに扱え、道具ごとの差分の書式の違いをスクリプトが背負わずに済む
- 差分のレビューの変更前は、GitのコミットかSVNのリビジョンである。`.work/diff.json`には変更前をリビジョン(`repositoryUri`、`revisionId`)で書き、取り出す先のフォルダは`begin`が決める。SARIF 2.1.0の`artifact.roles`の`added`、`modified`、`renamed`、`unmodified`は、基準の時点(baseline time)からの変化を表す(3.24.6)ので、基準をリビジョンとして持つ。変更後は、コミットかリビジョンなら変更前と同じ形で書き、作業ツリーならそのフォルダを書く
- パスはどれもワークスペースの中を指す相対パスで扱い、結果に手元の絶対パスを残さない。レビューの対象、比べる状態のフォルダ、指摘の付くファイルは、ワークスペースの外を指せない。外のファイルを扱うと、スナップショットの置き場所に特別な決まりが要るためである。スクリプトが書き込むのは、実行ディレクトリの中だけである
- `finish`は誤りを全部挙げて失敗する。エージェントが一度で直せるようにするためである
- スクリプトは拡張機能と同じ`core`と`services`を使う。形式の実装を1つにして、拡張機能とスキルが食い違わないようにする
- スクリプトは依存パッケージ無しで動くように、rolldownで1ファイルにまとめる。エージェントが中身を確かめられるように、縮めない
- `SKILL.md`は特定のモデルやエージェント製品に依存しない書き方にする。サブエージェントを起動できない環境では、1観点ずつ順にレビューする
- `disable-model-invocation: true`にして、`/swarm-review`で頼まれた時だけ動かす。観点の数だけサブエージェントを動かすので、エージェントが自動で読み込むと重い

### ビューアー

- 利用者には、コマンドパレットに慣れていない人も含む。操作はすべて画面のボタンと右クリックのメニューに置き、値を変えるものは設定画面に置く。履歴ビューのタイトルの歯車のボタンで、この拡張の設定だけを絞り込んで開く。拡張のコマンドは、画面のボタンから呼ぶためだけに登録し、コマンドパレットには出さない。キーボードショートカットも割り当てない。`scripts/command-palette.test.ts`で確かめる
- スナップショットは、`results.sarif`の`artifacts[].contents.text`から読み、専用のURIスキーム(`swarm-review:`)の`TextDocumentContentProvider`で返す。この文書は編集できない。`finish`が指摘の付いたファイルをUTF-8として読んで入れる
- 指摘はComments APIのスレッドで表示し、返信はできなくする(`canReply = false`)。スレッドは文書を開いた時に作り、閉じた時に消す。開いていない実行の指摘がコメントパネルに並ばないようにするため。範囲の端を見せるために、装飾も付ける
- 差分のレビューで変更の組にあるファイルは`vscode.diff`で開き、変更後の側の文書に指摘のスレッドを作る。組に無いファイルは1つの文書として開く
- 履歴ルートを`FileSystemWatcher`で見張り、実行ディレクトリか`results.sarif`が増減したら読み直す。`.work/`の変化では読み直さない。`results.sarif`が最後に置かれるので、書きかけの実行は「未完成」と表示される
- マルチルートのワークスペースでは、フォルダごとに履歴を読み、見張る。ツリーは、フォルダが2つ以上ある時だけフォルダの節を挟む。読み直しには世代の番号を付け、古い読み込みの結果で新しい結果を上書きしない
- 実行の削除は、確認してからごみ箱へ移す。ごみ箱が使えない環境(リモートやweb版)では、もう一度確認してから完全に消す。履歴フォルダの直下の実行ディレクトリ以外は消さない
- 既知の問題: web版の拡張ホストでは、コメントのスレッドが表示されない(VSCodium 1.116で確認)。装飾と読み取り専用の表示は動く。E2Eではweb版のコメントの確認だけを`test.fixme`にしている

## 文言の翻訳

英語と日本語を用意する。

- package.jsonに書く文言は`package.nls.json`と`package.nls.ja.json`に置く
- 実行時の文言は`vscode.l10n.t`で翻訳し、`l10n/bundle.l10n.ja.json`に置く
- 拡張機能が利用者に見せる文言は、`core`と`services`に持たせない。何を伝えるかをタグ付きの値で返し、`layers/vscode`の実装が翻訳する
- 例外として、エージェントに向けた文言は`core`と`services`に日本語で持つ。`results.sarif`と作業状態のJSONの検証理由と、スキルの書き出しスクリプトの誤りである。決まった規則から作る文で、エージェントが読んで直すためのものなので翻訳しない。拡張機能は、開けない実行の理由としてこの文をそのまま表示する

## ビルド

rolldownを直接呼ぶ`scripts/build.ts`で、拡張機能の2つのバンドルと、スキルの書き出しスクリプトを作る。

- desktop版は`dist/node/extension.js`にESMで出力する。VS Code 1.100以降は、`"type": "module"`の拡張をESMとして読み込む
- web版は`dist/web/extension.cjs`にCommonJSで出力する。web版の拡張ホストはESMを読めない。`"type": "module"`のパッケージで拡張子を`.js`にすると、「ESM modules are not supported in the web worker extension host」で起動しない。E2Eで確かめた
- スキルの書き出しスクリプトは`skills/swarm-review/scripts/swarm-review.mjs`にESMで出力する。生成物なのでGitには入れない
- `scripts/package.ts`が配布用の`.vsix`を作る。`scripts/check-vsix.ts`が、`.vsix`に`dist`の2ファイル、スキルの2ファイル、文言と説明書以外が入っていないことを検査する。E2Eのdriverが混入すると、この検査で落ちる
- `budgets.json`に、バンドルの大きさの上限を書く

最低のVS Codeは1.116とする。ESMの読み込みに1.100以降が要り、Node.js 24を同梱している必要がある。そのうえで、CIのLinuxのE2Eが使うnixpkgsのVSCodiumが1.116なので、実際に確かめているバージョンを最低のバージョンにした。`@types/vscode`も1.116に固定し、それより新しいAPIを型の段階で使えなくする。

## テスト

| 種類         | 対象                                        | VS Code  | ツール                             |
| ------------ | ------------------------------------------- | -------- | ---------------------------------- |
| 単体テスト   | `core`の純関数                              | 使わない | Vitest                             |
| 結合テスト   | `services`の手順と`layers/test`の組み合わせ | Test層   | Vitestと`@effect/vitest`           |
| 法則のテスト | `core`の純関数の約束                        | 使わない | TanStack Oracles(Vitestの上で動く) |
| E2E          | ビルドした拡張を本物のVS Codeで動かす       | 本物     | Playwrightの`_electron`            |

単体テストと結合テストは、どちらも1つのプロセスで完結するので、`pnpm test`でまとめて実行する。テストファイルは対象の隣に`*.test.ts`として置く。E2Eは`pnpm test:e2e`で分けて実行する。

### TanStack Oracles

`@tanstack/oracles`の`oracleProperty`で、`core`の約束を法則として書き、生成した入力で本番の関数と独立した模型を比べる。対象は、位置の変換、SARIFの書き出しと読み込みの往復、スナップショットを残す規則、ファイルの階層である。

- `@tanstack/oracles`は2026-12-03に公開されたearly preview(0.0.1)で、APIが変わりうる。採用は利用者の判断である。pnpmの供給網対策で、公開から7日経った0.0.1に固定している
- 入力の生成器は、縮約の時に値から元を辿れるもの(`fc.record`と候補からの選択)で組む。`resolve`で、整合の取れた値(`ReviewRun`など)に組み立てる
- ドライバーは、本番の関数を`layers/test/oracles.ts`の`observeOutcome`で呼び、例外を投げたらその文を観察として記録する。例外で止まる変異も、法則の比較で見分けるため
- 各法則には、わざと間違えた答えを法則が拒むことを確かめる`calibrations`を付ける。`layers/test/oracles.ts`の`oracleProperty`が2つ目の引数として必須にし、`@tanstack/oracles`の`oracleProperty`を直接使うことはoxlintが禁じる
- `pnpm oracle:gaps`が、本番のコードを変異させ、法則が見分けられない変異(gap)を数える。mutatorと同じく指標で、gapがあっても失敗にしない。CIはgapの数をジョブの概要に書く。gapを減らす時は、変異した行を直すのではなく、見えていない法則を足す

### ミューテーションテスト

カバレッジは、コードが実行されたことしか示さない。実装を書き換えてもテストが落ちない箇所を見つけるために、`@mizchi/mutator`で`core`と`services`の実装を1か所ずつ書き換え、単体テストと結合テストが落ちるかを確かめる。

- 生き残りとスコアは指標として扱い、失敗にはしない。100%を強制すると、ミュータントを落とすためだけに実装をなぞるテストが増える
- 全件の実行は時間がかかるので、毎回は動かさない。PRでは`--since`で変更した行と、変えたテストが届くコードだけを動かす。全件は1日1回の定期実行で動かし、スコアを記録する。作者の[運用の勧め](https://zenn.dev/mizchi/articles/mutation-test-quality)に従う
- 差分の外でアサーションを弱めた変更は、差分の実行では見つからない。mutatorは、前に検出していたテストを消した場合だけを差分の実行でも確かめる。それ以外は、定期実行のスコアの低下で気付く
- `src/services/ports.ts`は対象から外す。サービスの識別子の文字列だけで、空にしても観測できない
- 等価ミュータントは、理由を付けて`mutator.accepted.json`に記録する
- 検出できなかったミュータントの見直し方は、`node_modules/@mizchi/mutator/skills/mutation-test-loop/SKILL.md`にある

### E2Eの決まり

- 操作は画面から行う。利用者と同じく、クリックと入力欄を使い、コマンドパレットは使わない
- Nixの`xvfb-run`の画面は標準で640×480なので、ウィンドウが狭く、Swarm Reviewのアイコンはアクティビティバーの「Additional Views」の中に入る。このメニューの項目は、描画から100ミリ秒はマウスのボタンを離す操作を受け付けない(VSCodium 1.116の実装で確認)。そのため、項目はボタンを押してから離すまでを空けてクリックする(`e2e/pages/workbench.ts`の`MENU_CLICK_DELAY_MS`)。空けないと、エディタが暇な時にはクリックが100ミリ秒以内に届き、ビューが開かない
- 合否は画面に出たもので決める。拡張が保存したファイルのように、利用者が後で開けば見られる結果は、直接読んでよい
- 準備は、起動前に書くファイルで行う。ユーザー設定は`settings.json`に、開くファイルは一時的なワークスペースに書く。テストは`settings`、`files`、`openFolder`のオプションで指定する
- 起動後にVS Code APIで準備したいテストが出てきたら、テスト専用の拡張(driver)を`e2e/driver`に足す。driverを使えるのは準備用のフィクスチャだけにし、テスト本体から使えないことをfallowの境界検査で守る。いまの見本のテストには要らないので、雛形には入れていない
- 内部のデータで合否を決めたいテストは、E2Eではなく結合テストに書く
- 起動のたびに一時的なユーザーデータを作る。パスは短くする。macOSではソケットのパスが約103文字までのためである
- `ELECTRON_RUN_AS_NODE`を外してから起動する。他のツールがこれを設定していると、VS CodeがNode.jsとして起動してしまう
- 他の拡張は無効にする
- ロケーターはroleとラベルで書き、VS Codeの画面の操作は`e2e/pages`にまとめる
- web版は、desktop版のVS Codeに`--extensionDevelopmentKind=web`を渡し、web版の拡張ホストで動かして確かめる

VS Codeの実行ファイルは、環境変数`VSCODE_EXECUTABLE`があればそれを使い、無ければ`@vscode/test-electron`で最新の安定版をダウンロードする。

ダウンロードは、Playwrightの`globalSetup`(`e2e/global-setup.ts`)で一度だけ行い、パスを`VSCODE_EXECUTABLE`に入れてワーカーに渡す。ワーカーごとにダウンロードすると、同じ`.vscode-test`に同時に展開し、片方が書き込み中の`Code.exe`をもう片方が起動して、Windowsで起動に失敗した。

- Linuxでは、Nixの`e2e`シェルが`VSCODE_EXECUTABLE`にnixpkgsのVSCodiumを渡す。VSCodiumはVS Codeと同じソースから作られ、拡張機能のAPIも同じである。VS Code本体はunfreeで、nixpkgsのバイナリキャッシュに無く、ビルドの度にMicrosoftのサーバーから取得する必要があるので使わない。このバージョンは最低のバージョンでもある
- Windowsでは、最新の安定版をダウンロードする
- こうすると、CI全体で最低のバージョンと最新のバージョンの両方を確かめられる
- Playwrightは`_electron`でVS Codeを起動するだけで、ブラウザは使わない。そのためPlaywrightのブラウザのダウンロードは要らず、`@playwright/test`のバージョンをnixpkgsに合わせる必要もない

## 静的な検査

- oxlintで、型を使うルールも含めて検査する
- oxfmtで整形する
- fallowで、層の境界、禁止した呼び出し、未使用のコード、循環参照、重複を検査する
- rumdlでMarkdownを検査する
- oxlintの`no-restricted-properties`、`no-restricted-imports`、`no-restricted-globals`、`node/no-process-env`、`node/no-sync`、`typescript/consistent-type-assertions`で、「型と設計の原則」と、`AGENTS.md`の表にある決まりを守らせる。それぞれの理由は[lint-history.md](lint-history.md)にある
- 文書の例とCIの設定は、`scripts`のテストで実装と突き合わせる
- 自作のlintを6つ持つ
  - `ja-space`は、和文と英数字の間の半角空白を検出し、直す
  - `no-suppress`は、lintや型検査、ミューテーションテストを黙らせるコメントを禁止する
  - `no-comments`は、TypeScriptとJavaScriptのソースのコメントを全て禁止する
  - `pnpm-policy`は、供給網対策のpnpmの設定が消えたり緩められたりしていないかを検査する
  - `errors-as-values`は、`core`と`services`の`throw`と`try`を禁止する
  - `require-catch-binding`は、エラーを受けない`catch`を禁止する。受けたエラーを使わない`catch`は、oxlintの`no-unused-vars`が止める

## 開発環境

- Nixのflakeが、Node.js 24、pnpm 12、shellcheck、actionlintを固定する。E2E用の`e2e`シェルは、VS Codeとxvfbも加える。nixpkgsは安定版のチャンネルにし、7日以上前のrevに固定する
- `.envrc`に`use flake`を置く。direnvは補助で、無くても`nix develop`で同じ環境に入れる
- pnpmは、公開から7日以上経ったバージョンだけを入れる。依存のインストールスクリプトは、`allowBuilds`で許可したものだけを動かす
- 開発はLinuxかWSLの上で、Nixの開発環境で行う。開発の道具を入れる仕組みをNixとpnpmの2つに限るためである。Windowsの上で動くことは、CIの`check (Windows)`で確かめる
- lefthookで、pre-commitに変更したファイルの整形とlint、pre-pushに`pnpm check`を動かす。設定は`lefthook.yml`にある
- lefthookはnpmで入れ、バージョンを`package.json`で固定する。他のlintの道具と同じく、pnpmの供給網対策とDependabotの更新が効く。インストールスクリプトは動かさず(`allowBuilds`で`false`)、`pnpm install`の`prepare`が`lefthook install`を実行する

## CI

- LinuxとWindowsで、lint、型検査、テスト、ビルド、E2Eを動かす。有名な拡張の多くがこの2つを使っている。WindowsではNixが動かないので、Node.jsとpnpmを直接入れる。バージョンは`.node-version`と`package.json`の`packageManager`から読む。`engines.node`は`^24.22.1`の範囲にする。完全に固定すると、Node.jsを自前で用意するDependabotがインストールで止まるため。Linuxでは`scripts/check-env.ts`が、Nixの入れたNode.jsとpnpmがこの2つと一致することを検査する。こうして、バージョンを書く場所を`flake.lock`、`.node-version`、`package.json`に限り、食い違えばCIで落とす
- PRでは、Linuxで変更した行のミューテーションテストを動かし、結果をジョブの概要に書く。全件のミューテーションテストとTanStack Oraclesのgapは、時間がかかるので`mutation.yml`で1日1回動かす
- CIは、手元の`pnpm check`がまとめて動かす検査を、1つずつのステップに分けて動かす。どの検査で落ちたかが一覧で分かる。`scripts/ci-steps.test.ts`が、`pnpm check`の検査がLinuxとWindowsのジョブに全部あることを確かめる
- CodeQLと、プルリクエストで増える依存関係のレビューを動かす。既に入っている依存の`pnpm audit`は、週1回の定期実行で動かす。プルリクエストで動かすと、修正版の無い勧告が出たときに無関係な変更まで落ちる
- Actionsは、タグではなくコミットのハッシュで固定する。リポジトリの設定（`.github/settings/`）でもハッシュでの固定を必須にする
- 依存関係の更新はDependabotに任せる。npm、GitHub Actions、Nixのいずれも、公開から7日経つまで更新しない。Renovateは使わない。Dependabotは設定ファイルだけで動き、GitHubのアプリを入れる必要がないため
- タグを付けると、`.vsix`を作ってGitHubのReleaseに添付する。Marketplaceには公開しない

## 採用しなかったもの

- Biome。型を使うlintが、TypeScript本体ではなく独自の型推論で動くため
- `node --test`。Effectの層やTestClockを扱う仕組みが無いため
- `@vscode/test-cli`とMocha。E2EはPlaywrightに一本化した
- `gh actions-lock`。この雛形を作った環境では使えず、ハッシュでの固定とDependabotで足りるため
- `@vscode/test-web`。web版の確認は、desktop版のVS Codeのweb版拡張ホストで行う
- tsdown。型定義の生成など、ライブラリ向けの機能が中心のため
- 保存の入れ物としてのzipとSQLite。zipは、返信などを足すたびに全体を書き直す必要がある。SQLiteは、スキル側にsqlite3かPythonが要り、中身をテキストエディタで確かめられない。今要る操作(一覧と1回分を開く)はディレクトリで足りる。実行をまたぐ検索が要れば、ディレクトリから作り直せる索引として後から足す
- 指摘の形式としてのReviewdog Diagnostic Format。2020年から提案の段階のままで、作者もSARIFを標準の候補に挙げている
- MicrosoftのSARIF Viewer拡張。今のファイルに波線を出す作りで、編集で位置がずれる問題を解決しない。履歴、スナップショット、差分の前後の表示も無い
- hk。npmで配布されず、使っている安定版のnixpkgsには無いか古いバージョンしか無いので、miseで入れる必要があった。開発環境をNixだけにするため、lefthookに戻した。以前lefthookをやめた理由は、pnpmの`trustPolicy: no-downgrade`が2.2.2を拒んだことだったが、2.2.4は通る
- mise。hkを入れるためだけに使っていた
