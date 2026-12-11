# 設計

Swarm Reviewの構成と、その構成にした理由を書く。[vscode-ext-template](https://github.com/kkun84/vscode-ext-template)から作ったので、雛形に由来する決まりもここに残している。

## 目的

レビュー観点のMarkdownファイルを多数使うコードレビューを、エージェントのスキルで並列に行い、結果を保存して後から読み取り専用で見られるようにする。

- レビューはスキル(`skills/swarm-review/SKILL.md`)が行う。観点1件につきサブエージェントを1体起動し、同時に最大10体で動かす。拡張機能はLanguage Model APIを使わない
- 結果は、実行1回を1つのディレクトリにしてワークスペースに保存する。形式は[review-run-format.md](review-run-format.md)にある。拡張機能以外の道具(既存のレビュー拡張機能など)も同じ形式で書けるようにする
- 拡張機能は、スキルの配布と、結果のビューアーを受け持つ。ビューアーはレビュー時点のスナップショットを表示するので、元のファイルを編集しても指摘の位置がずれない
- desktop版とweb版の両方で動く形を標準にする。web版をやめる時は、入口とビルドを1つ消すだけで済むようにする
- テストからモックライブラリを無くす。VS Codeとの境界はEffectの層で差し替える
- 規約は文書だけでなく、lint、型、fallowの境界検査で機械的に守らせる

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

- `core`は`effect`だけに依存する。`vscode`、Node.jsの組み込みモジュール、時刻と乱数の取得を使わない。時刻は引数で受け取る
- `services`は`core`と`effect`だけに依存する。`vscode`もNode.jsの組み込みモジュールも使わない
- `layers/vscode`、`layers/test`はNode.jsの組み込みモジュールを使わない。web版だけの実装が要るようになったら`layers/web`に置く。今は無い
- Node.jsの組み込みモジュールを使ってよいのは`layers/node`、`scripts`、`e2e`だけにする
- `entrypoints/node`と`entrypoints/web`は互いに依存しない。`entrypoints/web`は`layers/node`に依存しない
- `entrypoints/cli`は、`layers/node`、`services`、`core`だけに依存する

## EffectとVS Codeのつなぎ方

`entrypoints/shared`が、`activate`の中で`ManagedRuntime`を作る。コマンドの処理はすべてこの実行環境の上で動かし、`deactivate`で`ManagedRuntime`を破棄する。破棄すると、層が`Effect.acquireRelease`で確保した出力チャネルなどの資源が逆順に解放される。

`ManagedRuntime`が持つのはロガーだけである。`FileStore`と`Settings`はワークスペースフォルダごとに違うので、処理を動かす時に`layers/vscode/workspace.ts`の`inFolder`でそのフォルダの層を渡す。

- コマンドは、ID、引数のSchema、処理のEffectを1組にした定義で登録する。`vscode.commands.registerCommand`に渡す関数は、引数をSchemaでdecodeしてから処理のEffectを実行する
- 処理が型付きのエラーで失敗したら、エラーの種類に応じた翻訳済みの文言を通知する。想定外の欠陥で失敗したら、詳細をログに残し、一般的な文言を通知する
- ログはEffectの`Logger`を、VS Codeの`LogOutputChannel`へ流す
- 時刻はEffectの`Clock`から取る。結合テストでは`TestClock`で固定できる

## 境界での検証

外から入る値は、使う前にすべてSchemaでdecodeする。

例外は`results.sarif`と作業状態のJSON(`.work/manifest.json`と指摘ファイル)である。これらは`core/json-reader.ts`の小さな読み取り関数で読む。`core`を`effect`の`Schema`に依存させずに保つためと、誤りの場所をJSONのパス(`runs[0].results[3].guid`)で日本語の理由と一緒に返し、エージェントが一度で直せるようにするためである。

- 設定値。不正な値は既定値に戻し、警告をログに残す
- `globalState`などの保存データ
- コマンドの引数。コマンドは他の拡張やキー割り当てからも任意の値で呼ばれる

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
- `finish`は誤りを全部挙げて失敗する。エージェントが一度で直せるようにするためである
- スクリプトは拡張機能と同じ`core`と`services`を使う。形式の実装を1つにして、拡張機能とスキルが食い違わないようにする
- スクリプトは依存パッケージ無しで動くように、rolldownで1ファイルにまとめる。エージェントが中身を確かめられるように、縮めない
- `SKILL.md`は特定のモデルやエージェント製品に依存しない書き方にする。サブエージェントを起動できない環境では、1観点ずつ順にレビューする
- `disable-model-invocation: true`にして、`/swarm-review`で頼まれた時だけ動かす。観点の数だけサブエージェントを動かすので、エージェントが自動で読み込むと重い

### ビューアー

- スナップショットは、専用のURIスキーム(`swarm-review:`)の`TextDocumentContentProvider`で返す。この文書は編集できない。文字コードは保存形式の`encoding`で復号し、VS Codeの設定に依存させない
- 指摘はComments APIのスレッドで表示し、返信はできなくする(`canReply = false`)。スレッドは文書を開いた時に作り、閉じた時に消す。開いていない実行の指摘がコメントパネルに並ばないようにするため。範囲の端を見せるために、装飾も付ける
- 差分レビューは`vscode.diff`で開き、指摘が指す側の文書にスレッドを作る
- 履歴ルートを`FileSystemWatcher`で見張り、実行ディレクトリか`results.sarif`が増減したら読み直す。スナップショットや`.work/`の変化では読み直さない。`results.sarif`が最後に置かれるので、書きかけの実行は「未完成」と表示される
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

最低のVS Codeは1.116とする。ESMの読み込みに1.100以降が要り、Node.js 24を同梱している必要がある。そのうえで、CIのLinuxのE2Eが使うnixpkgsのVSCodiumが1.116なので、実際に確かめている版を最低の版にした。`@types/vscode`も1.116に固定し、それより新しいAPIを型の段階で使えなくする。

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
- ドライバーは、本番の関数が例外を投げたら、その文を観察として記録する(`layers/test/oracles.ts`)。例外で止まる変異も、法則の比較で見分けるため
- 各法則には、わざと間違えた答えを法則が拒むことを確かめる`calibrations`を付ける
- `pnpm oracle:gaps`が、本番のコードを変異させ、法則が見分けられない変異(gap)を数える。mutatorと同じく指標で、gapがあっても失敗にしない。CIはgapの数をジョブの概要に書く

### ミューテーションテスト

カバレッジは、コードが実行されたことしか示さない。実装を書き換えてもテストが落ちない箇所を見つけるために、`@mizchi/mutator`で`core`と`services`の実装を1か所ずつ書き換え、単体テストと結合テストが落ちるかを確かめる。

- 生き残りとスコアは指標として扱い、失敗にはしない。100%を強制すると、ミュータントを落とすためだけに実装をなぞるテストが増える。改善は、PRの警告と、AIへの指示（`AGENTS.md`）で働きかける
- テストを弱めた変更だけは失敗にする。変わっていないコードについて、前は検出できたミュータントを今は検出できない場合で、mutatorの`--include-test-changes`が`detectionRegression`として報告する。実装の差分に現れないので、スコアの低下だけでは見落とす。判定は`scripts/mutation-report.ts`に置き、何も検出しない新しいテスト（`newTestNoKills`）は警告に留める。`mutator accept`で通すことはしない。`mutator.accepted.json`は等価ミュータント専用である
- 比べる相手は、前回の実行の結果ではなく、毎回その場で作る。比べる相手（`origin/main`か、PRのマージ先）と`HEAD`の分岐点のコミットを`git worktree`で一時ディレクトリに取り出し、全件を実行して、その結果を`.mutator`に入れてから差分を実行する。手順は`scripts/mutation-diff.ts`に置き、pre-pushとCIで同じものを動かす。前回の結果に頼ると、次の問題が起きたため
  - mutatorは、Node.jsの版、`package.json`、ロックファイル、`pnpm-workspace.yaml`、`tsconfig.json`、`vitest.config.ts`、mutatorの設定のどれかが違う結果を比べる相手に使わず、判定が黙って外れる。`package.json`に空白を1つ足すだけで、テストを弱めた変更が通った。Vitestの`setupFiles`と`globalSetup`のファイルもハッシュに入る。そこで分岐点には、これらのファイルを今の作業ツリーから写してから依存を入れる。写すファイルは`node_modules/@mizchi/mutator/src/reuse.ts`の`environmentHash`と、mutator-vitestの`configFiles`に合わせている。`setupFiles`と`globalSetup`は、Vitestの`resolveConfig`で今の設定を読んで求める
  - 手元の前回の実行は別のブランチのものかもしれず、ブランチを切り替えると無関係なpushが止まった。止まった記録はsnapshotに残り、再実行しても消えなかった
  - CIでmainの結果をActionsのキャッシュで引き継ぐと、7日使われなかったキャッシュが消えて判定が止まる。テストを弱めた変更が一度mainに入ると、後の無関係なPRが落ち続ける
- 分岐点の依存は`pnpm install --frozen-lockfile --offline --ignore-scripts`で入れる。`.npmrc`も写す。`--ignore-scripts`は、`prepare`がこのリポジトリのGitのフックを書き換えないようにするため。`node_modules`のsymlinkは使わない。mutatorの`--since`が、未追跡のsymlinkを読んで失敗するため。worktreeは、割り込まれても消す
- 分岐点のテストが今の依存で落ちるなど、比べる相手を作れなかったときは、原因と直し方を出して失敗にする。多くは依存の更新でテストが壊れたときで、そのときは普段のテストも落ちるので、失敗にしても手間は増えない。破壊的な依存の更新と、それに合わせたテストの直しを同じPRに入れると必ず失敗するので、新旧どちらでも通る直しを先にmainに入れる。どうしても分けられないときは管理者が判断する。通すと、その間はテストを弱めた変更も通る。`setupFiles`を足す変更とテストを消す変更を同時に入れると、基準を作れずにすり抜けたことがある。作ったのにmutatorが比べられなかったとき（`comparison: "unavailable"`）も、仕組みの故障なので失敗にする。レポートの形が変わったときも、黙って0件にせず失敗にする。`schemaVersion`は`"2"`だけを受け付ける
- 基準も今の設定で作るので、`vitest.config.*`の`include`や`exclude`、`mutator.config.*`の対象を狭めた変更は、差分に現れない。テストファイルを残したまま集めないようにすると、テストを消したのと同じなのに通った。そこで、分岐点の設定で集めていたテストファイル（`vitest list --filesOnly`を、分岐点の設定と今の作業ツリーで動かして求める）と、対象だったソースファイル（mutatorと同じ既定と除外で求める）のうち、今もあるのに今の設定から外れたものを失敗にする。どちらも今の作業ツリーで求めるので、ファイルの名前を変えただけでは失敗しない
- `excludedMutators`、`plugins`、`arid`などでミュータントの種類を減らした変更も、差分に現れない。テストを弱め、それが検出していたミュータントを設定で消すと通った。`tsconfig*.json`を変えてミュータントを`CompileError`にした変更も同じで、基準も今の`tsconfig`で作るので、両方で`CompileError`になって比べる対象から消える。設定のキーを並べて調べると、新しいキーで漏れるので、結果の集合で比べる。`mutator.config.*`、`tsconfig*.json`、`vitest.config.*`、今と分岐点のVitestの設定が読む`setupFiles`と`globalSetup`のどれかが分岐点と違えば、基準のworktreeでそれらを分岐点の物に戻す（依存のファイルは今のまま）。分岐点の設定でミュータントを実行せずに数え（mutatorの`dist/run.js`の`listMutants`）、今の設定の基準で`Killed`でないもの（今の設定で消えたものを含む）を`--only --kill-matrix`で実行する。`Timeout`を検出に含めると、外れても数えないので、`Killed`でないものを数える。そこで`Killed`なら、設定で比べる対象から外れたものである
- 設定で外れたもののうち、検出していたテストに変えたテスト（下の項目と同じ数え方）を含むものは、今の作業ツリーの写し（追跡しているファイルと、無視していない未追跡のファイル）を一時ディレクトリに作り、設定を分岐点の物に戻して依存を入れ、`--only --kill-matrix`で実行し直す。今は検出されなければ失敗、検出されれば警告にする。前は、検出していたテストが変わっていれば失敗にしていたが、`excludedMutators`を足して、テストが読み込むソースのコメントを変えるだけで失敗した。今の作業ツリーで数えられないもの（ソースが変わったもの）は、ソースの変更なので判定の対象外とし、警告にする。実行し直しの結果が`Pending`、`Ignored`か結果が無ければ、確かめられないので失敗にする
- `setupFiles`で`expect`を無力化するなど、テストの設定と準備のファイルを使うと、基準も同じ準備で作るので検出できない。判定のスクリプトや`package.json`の`scripts`を書き換えても外せる。機械では防ぎきれないので、テストの設定と準備のファイル、`tsconfig*.json`、mutatorの設定、判定のスクリプト、それを呼ぶ`package.json`、`lefthook.yml`、`.github/workflows`が変わったら警告し、人が確かめる。CIは`package.json`の`scripts`を通さず、`node scripts/mutation-diff.ts`を直接呼ぶ
- 関数を書き換えてそのテストも消すと、書き換えた箇所は変わったコードとして扱われ、検出できないミュータントの警告にはなるが失敗にはならない。生き残りを失敗にしない方針の帰結である。テストがファイルから読むデータの変更も検出しない
- 差分の実行には、いつも`--kill-matrix`を付ける。mutatorは、前に検出したテストのどれかが変わっていなければ前の「検出した」をそのまま使う。負荷の高いときに、そのミュータントと関係の無いテストがたまたま落ちると、基準でそのテストも検出したテストに数えられ、本当に検出していたテストを弱めても見逃した（負荷をかけて再現すると、7回に1回ほど）。`--kill-matrix`を付けると、範囲の中の「検出した」のうち、前に`--kill-matrix`で実行していないものは使い回さず実行し直す（`node_modules/@mizchi/mutator-core`の`src/plan.ts`の`reuse`）。基準は`--kill-matrix`を付けずに作るので、範囲の中の「検出した」はすべて実行し直される。何も検出しない新しいテストも手元で見つかる
- モジュールの直下の正規表現など、読み込みの時に一度だけ動くコードのミュータントは、どのテストが届くかが記録されないので、差分の実行に選ばれない。テストを残してアサーションだけを消すと、mutatorは前の「検出した」を残して見逃した。そこで、基準で検出したテストに変えたテストを含み、関数の中身が変わっておらず、今回確かめていない（`--kill-matrix`で実行した「検出した」ではない）ミュータントを、`--only --kill-matrix`で実行し直し、`Survived`か`NoCoverage`なら失敗にする。`Ignored`、`Pending`、結果が無いときと、基準のレポートやsnapshotが読めないときも失敗にする。検出の状態は、mutatorの`src/status.ts`の`Killed`、`Timeout`、`RuntimeError`に、`CompileError`を足す。ソースに型の注釈を足すだけで、前は`Killed`だったミュータントが`CompileError`になり、テストは弱くなっていないのに失敗したため
- 変えたテストは、mutatorが挙げたもの（レポートの`testChanges`の変えたか消したものと、`selectionReasons[].tests`）と、テストのファイルか、それが読み込むファイルが分岐点からの差分にあるものである。読み込むファイルは、基準と今のsnapshotの`deps`（Viteのモジュールグラフを推移的に辿ったもの）を合わせて取る。`testChanges`は差分にテストファイルがあるものに限るので、ヘルパーだけを弱めると漏れた。テストが変わったかを問わずに選ぶ案は採らない。mutator 0.4.5は差分の外の結果をsnapshotに`Pending`として残すので、関係の無い変更でもほぼ全件を実行し直すことになる
- `mutator.config.*`に`since`、`timeBudget`、`mutantsPerLine`、`shard`、`reportDir`、`sharedCache`、`runner`、`vitestConfig`、`jestConfig`、`playwrightConfig`があれば、基準を作る前に名前を挙げて失敗にする。基準の全件が途中で打ち切られたり、判定が読む結果と食い違ったりするため。`since`か`timeBudget`を足すだけで通った。`sharedCache`は、基準と今が`.git/mutator`の同じ結果を読み書きし、毎回その場で作る前提が崩れる。この雛形は既定のVitestと`vitest.config.*`を使い、判定もそれでテストを集めるので、別のテストランナーや設定を指す項目は、集める対象と実行する対象を食い違わせる。それでも基準の全件に`Pending`が残れば、基準を作れなかったとして失敗にする。差分の実行で実行しなかったミュータントがあっても失敗にする。`.mutator`がGitで追跡されていても失敗にする
- 同じ作業ツリーで2つ同時に動かさないように、Gitの管理ディレクトリにロックを置き、プロセス番号と一時ディレクトリを書く。強制終了で残ったロックは、書いたプロセスがもう無ければ、一時ディレクトリとworktreeの登録を消して取り直す。一時ディレクトリは、今の`tmpdir()`ではなくロックに書いたパスで消す。`nix develop`では`TMPDIR`がシェルごとに変わり、前は消せなかった。消すのは、`mutation-base-`で始まる名前の絶対パスのときだけにする。取り直しの途中の印のディレクトリ（`.reclaim`）が残ったときは、`rm -r`で消すように案内する。親だけを強制終了すると、子のmutatorは終わるまで動き続けるので、その間に次を動かすと`.mutator`を取り合うことがある。古いロックを2つが同時に見つけても、取り直すのは`mkdir`で役を得た1つだけにする。ロックは書きかけを読まれないように、別の名前で書いてから`link`で作る
- mutatorの設定は、mutatorが探すのと同じ順（`mutator.config.ts`、`.mts`、`.mjs`、`.js`、`.json`）で読み、どの形式でも基準へ写し、変われば警告する
- 基準で`Timeout`か`RuntimeError`で検出していたミュータントは、判定の外である。mutatorは基準で`Killed`だったものだけを比べる。実行し直しの結果は、`Timeout`、`RuntimeError`、`CompileError`も検出とみなす
- テストではなくソースの変更で検出が減る場合は、判定の外である。ソースのファイルの名前を変えるか移して、同時にテストを弱めると、変わったコードとして扱われ、警告だけになる。ソースを変えた結果、変えていない他の関数のミュータントを検出できなくなっても、判定しない。逆に、ソースを変えた結果、呼ぶ側のミュータントが等価になると、呼ぶ側のテストが変わったとみなされて実行し直され、失敗することがある。mutatorかテストの設定と、テストが読み込むソースを同じPRで変えたときも、ソースの変更で検出されなくなったミュータントで失敗することがある。そのときは設定の変更を別のPRに分ける。多くのテストが読み込むソースを変えると、実行し直しが増えて遅くなる
- 判定が出した注釈は最後にまとめて出し、集計の行（`判定の結果: エラーN件、警告M件`）を1回だけ出す。エラーには、mutatorの`detectionRegression`だけでなく、判定が自分で見つけたもの（実行し直し、設定で外れたもの、集めなくなったテスト、実行しなかったミュータントなど）をすべて数える。前は、mutatorの件数だけを「テストが弱くなった箇所: 0件」と出した後にエラーが続き、通ったように読めた。mutatorの件数は「mutatorの報告」と分かる形で添える。終了コードは、エラーの注釈の有無で決める
- 検出が減らない弱め方（アサーションの削除や、`toBe`から`toBeFalsy`への弱めなど）は通る。他のテストが同じミュータントを検出していれば、ミューテーションテストで測る検出力が落ちていないためである。テストを丸ごと消した場合だけは、mutatorのレポートの`testChanges.removed`から、消したテストを1件ずつ警告し、集計の行にも数える。警告は終了コードを変えない。mutatorはテストをid（ファイルと題名）で比べるので、題名を変えたテストは、消したテストと足したテストになる。中身が同じかは分からないので、同じファイルに足したテストがあれば、題名を変えただけかもしれないと書く
- Vitestの`testNamePattern`など、テストファイルは集めたままテストを外す設定は、機械では確かめない。`vitest.config.*`が変わったときの警告と、人の確認に頼る
- mutatorを上げたときに、判定が黙って外れないかを`scripts/mutation-diff-selftest.ts`で確かめる。一時的なGitリポジトリで、何も変えなければ成功し、テストやアサーションを消すか、判定を外す設定を足せば失敗することを見る。モジュールの直下のコードを確かめるアサーションを、テストから消す場合とヘルパーから消す場合、`since`か`timeBudget`を足す場合、`excludedMutators`でミュータントを消す場合、`tsconfig.json`でミュータントを`CompileError`にしてテストを消す場合も含む。`excludedMutators`を足してテストが読み込むソースのコメントを変えるだけなら成功することも見る。テストの題名だけを変えると、警告を出して成功することも見る。約2分かかるので`pnpm check`には入れず、CIの`check (Linux)`で毎回動かす
- 基準のrefが無いときに何もしないのは、手元のpre-push（`--skip-without-base`）だけにする。CIで基準が無いのは設定の誤りなので失敗にする。知らない指定は終了コード2で止める。同じ作業ツリーで2つ同時に動かすと`.mutator`を取り合ってmutatorが落ちるので、Gitの管理ディレクトリにロックを置き、後から動かした方を失敗にする
- 所要時間は、この雛形を手元で測ると、変更が無いときに約30秒、テストを変えたときに約50秒である。半分ほどが分岐点の全件の実行で、テストを変えたときは`--kill-matrix`で範囲の中のミュータントを全部のテストで実行し直す分が加わる
- CIでは、PRでテストを弱めた変更があれば`check (Linux)`を失敗させる。`check (Linux)`はマージに必須のチェックである。変更した行の検出漏れはPRの差分に警告として表示する。GitHubが1ステップに表示する警告は10件までなので、変更した行に絞る。警告はmutatorではなく`scripts/mutation-report.ts`が出す。mutatorの注釈は「等価ならmutator accept」と案内し、テストを弱めた変更の失敗の横に並ぶと、acceptで通してよいように読めるため。mutatorの注釈を止めると消える、変更の中で飛ばしたテストと、テストランナーが拾わないテストファイルの警告も、`scripts/mutation-report.ts`が出し直す。続けて、判定が残した`.mutator`を消してから全件を実行し、全体のスコアをジョブの概要に出す。判定が失敗しても、スコアは出す。mainへのpushでは全件だけを実行する
- mutatorの設定（`mutator.config.*`）と`mutator.accepted.json`を変えると、テストを弱めずに検査の範囲を狭められるので、PRで変わったら警告する
- `src/services/ports.ts`は対象から外す。サービスの識別子の文字列だけで、空にしても観測できない
- 等価ミュータントは、理由を付けて`mutator.accepted.json`に記録する

### E2Eの決まり

- 操作は画面から行う。コマンドパレット、入力欄、クリックを使う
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

- Linuxでは、Nixの`e2e`シェルが`VSCODE_EXECUTABLE`にnixpkgsのVSCodiumを渡す。VSCodiumはVS Codeと同じソースから作られ、拡張機能のAPIも同じである。VS Code本体はunfreeで、nixpkgsのバイナリキャッシュに無く、ビルドの度にMicrosoftのサーバーから取得する必要があるので使わない。この版は最低の版でもある
- Windowsでは、最新の安定版をダウンロードする
- こうすると、CI全体で最低の版と最新の版の両方を確かめられる
- Playwrightは`_electron`でVS Codeを起動するだけで、ブラウザは使わない。そのためPlaywrightのブラウザのダウンロードは要らず、`@playwright/test`の版をnixpkgsに合わせる必要もない

## 静的な検査

- oxlintで、型を使うルールも含めて検査する
- oxfmtで整形する
- fallowで、層の境界、禁止した呼び出し、未使用のコード、循環参照、重複を検査する
- rumdlでMarkdownを検査する
- 自作のlintを4つ持つ
  - `ja-space`は、和文と英数字の間の半角空白を検出し、直す
  - `no-suppress`は、lintや型検査、ミューテーションテストを黙らせるコメントを禁止する
  - `no-comments`は、TypeScriptとJavaScriptのソースのコメントを全て禁止する
  - `pnpm-policy`は、供給網対策のpnpmの設定が消えたり緩められたりしていないかを検査する

## 開発環境

- Nixのflakeが、Node.js 24、pnpm 12、shellcheck、actionlintを固定する。E2E用の`e2e`シェルは、VS Codeとxvfbも加える。nixpkgsは安定版のチャンネルにし、7日以上前のrevに固定する
- `.envrc`に`use flake`を置く。direnvは補助で、無くても`nix develop`で同じ環境に入れる
- pnpmは、公開から7日以上経った版だけを入れる。依存のインストールスクリプトは、`allowBuilds`で許可したものだけを動かす
- 開発はLinuxかWSLの上で、Nixの開発環境で行う。開発の道具を入れる仕組みをNixとpnpmの2つに限るためである。Windowsの上で動くことは、CIの`check (Windows)`で確かめる
- lefthookで、pre-commitに変更したファイルの整形とlint、pre-pushに`pnpm check`と差分のミューテーションテストを動かす。テストを弱めた変更はpushを止める。設定は`lefthook.yml`にある
- lefthookはnpmで入れ、版を`package.json`で固定する。他のlintの道具と同じく、pnpmの供給網対策とDependabotの更新が効く。インストールスクリプトは動かさず(`allowBuilds`で`false`)、`pnpm install`の`prepare`が`lefthook install`を実行する

## CI

- LinuxとWindowsで、lint、型検査、テスト、ビルド、E2Eを動かす。有名な拡張の多くがこの2つを使っている。WindowsではNixが動かないので、Node.jsとpnpmを直接入れる。版は`.node-version`と`package.json`の`packageManager`から読む。`engines.node`は`^24.22.1`の範囲にする。完全に固定すると、Node.jsを自前で用意するDependabotがインストールで止まるため。Linuxでは`scripts/check-env.ts`が、Nixの入れたNode.jsとpnpmがこの2つと一致することを検査する。こうして、版を書く場所を`flake.lock`、`.node-version`、`package.json`に限り、食い違えばCIで落とす
- Linuxでは、ミューテーションテストも動かす。PRで変更した行の検出漏れは警告として表示し、テストを弱めた変更だけを失敗にする
- CIは、手元の`pnpm check`がまとめて動かす検査を、1つずつのステップに分けて動かす。どの検査で落ちたかが一覧で分かる。`pnpm check`に検査を足したら、`ci.yml`にも同じステップを足す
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
- hk。npmで配布されず、使っている安定版のnixpkgsには無いか古い版しか無いので、miseで入れる必要があった。開発環境をNixだけにするため、lefthookに戻した。以前lefthookをやめた理由は、pnpmの`trustPolicy: no-downgrade`が2.2.2を拒んだことだったが、2.2.4は通る
- mise。hkを入れるためだけに使っていた
