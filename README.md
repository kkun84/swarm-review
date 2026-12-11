# Swarm Review

レビュー観点のMarkdownファイルを全部使って、エージェントのスキルでソースコードを並列にレビューし、結果を保存して後から見るためのVS Code拡張機能です。

- チャットで`/swarm-review`を送ると、観点ファイル1件につきサブエージェントを1体起動し、同時に最大10体でレビューします
- 結果は実行1回を1つのフォルダにして、ワークスペースの`.review-history`に保存します。形式はSARIF 2.1.0で、[docs/review-run-format.md](docs/review-run-format.md)にあります
- 「レビュー履歴」ビューで、レビュー時点のコードを読み取り専用で開き、指摘をコメントで見られます。元のファイルを編集しても、指摘の位置はずれません
- ファイル、フォルダ、2つのフォルダの差分をレビューできます。差分は差分ビューで開き、変更前と変更後の両方に指摘を出します

## 使い方

1. レビュー観点のMarkdownファイルを、ワークスペースの`review-criteria`フォルダに置きます。1ファイルが1観点で、最初の見出しが観点の名前になります。サブフォルダに分けても構いません
2. チャットで`/swarm-review`を送り、続けて対象を書きます。例: `/swarm-review src/app`、`/swarm-review release/v1 release/v2 の差分`
3. 終わると、アクティビティバーの「Swarm Review」の「レビュー履歴」に実行が増えます。ファイルや指摘を選ぶと、レビュー時点のコードが開きます

- 観点フォルダを変える時は、依頼に書きます(例: `観点はdocs/review`)
- UTF-8でないファイル(Shift_JISなど)があると、エージェントが文字コードを尋ねます
- マルチルートのワークスペースでは、フォルダごとに履歴を表示します。スキルは、エージェントが作業するフォルダに保存します
- 履歴フォルダは設定`swarmReview.historyFolder`で変えられます。フォルダごとに設定できます。バージョン管理には入れないでください(SVNは`svn:ignore`、gitは`.gitignore`)
- スキルはNode.jsで書き出しスクリプトを動かします。エージェントのターミナルで`node`が使える必要があります
- スキルは他の道具からも使えます。結果の形式は[docs/review-run-format.md](docs/review-run-format.md)に従えば、どの道具が書いても履歴ビューで見られます

### 既知の問題

- web版(vscode.devなど)では、指摘のコメントが表示されません。範囲の強調と読み取り専用の表示は動きます
- 拡張機能から配布したスキルが同梱のスクリプトを実行できるかは、エージェント製品がスキルのフォルダの場所をエージェントに渡すかによります。VS CodeのCopilotで動くことは、実機で確かめていません

## 構成

[vscode-ext-template](https://github.com/kkun84/vscode-ext-template)から作りました。

| 分類             | 採用したもの                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 言語とライブラリ | TypeScript 7、Effect 4                                                                                                       |
| ビルド           | rolldown（デスクトップ版はESM、Web版はCJS、スキルのスクリプトはESM）                                                         |
| 型検査           | `@effect/tsgo`（Effectの診断を含む）                                                                                         |
| lintと整形       | oxlint（型情報あり）、oxfmt、fallow、rumdl、カスタムlint 4種                                                                 |
| テスト           | Vitest（単体と結合）、TanStack Oracles（法則のテスト）、Playwright（実際のエディタでE2E）、mutator（ミューテーションテスト） |
| パッケージ       | `@vscode/vsce`                                                                                                               |
| 開発環境         | Nix flake（LinuxかWSL）、pnpm、lefthook、direnv（任意）                                                                      |
| CI               | GitHub Actions（LinuxとWindows）、CodeQL、Dependabot                                                                         |

採用しなかったものと、その理由は[docs/design.md](docs/design.md)にあります。

## 開発

```sh
nix develop          # またはdirenvで自動に
pnpm install         # Gitのフック(lefthook)も入る
pnpm check           # lint、型検査、テスト、ビルド、サイズの上限、.vsixの中身
pnpm test:e2e        # E2E。LinuxではNixの`.#e2e`シェルの中でxvfb-run -aを付ける
pnpm mutation:diff   # origin/mainから変えた行だけのミューテーションテスト
pnpm mutation        # ミューテーションテストを全件。レポートは.mutator/report/index.html
pnpm oracle:gaps     # TanStack Oraclesの法則が見分けられない変異を数える。レポートは.oracle-gaps/summary.md
pnpm package         # .vsixを作る
```

開発はLinuxかWSLの上で、Nixの開発環境で行います。Windowsでは、WSLの中でリポジトリをWSLのファイルシステム(`~/`の下)に置き、VS CodeのWSL拡張機能で開きます。`/mnt/c`の下に置くと、ファイルの読み書きが遅くなります。Windowsの上で動くことは、CIの`check (Windows)`で確かめます。

`pnpm build`が、スキルの書き出しスクリプトを`skills/swarm-review/scripts/swarm-review.mjs`に作ります。生成物なのでGitには入れません。

## ミューテーションテスト

[@mizchi/mutator](https://github.com/mizchi/mutator) で、テストが実装の変更を検出できるかを確かめます。対象は`src/core`と`src/services`です。結果はテストを見直すための指標で、テストが検出できないミュータント（生き残りと、どのテストも届かないもの）があっても失敗にはしません。

- 全件は時間がかかるので、毎回は動かしません。手元とPRでは`pnpm mutation:diff`（`mutator --since origin/main --include-test-changes`）で、変えた行と、変えたテストが届くコードだけを動かします
- 全件は`.github/workflows/mutation.yml`が1日1回動かし、スコアをジョブの概要に書きます。手動でも動かせます
- 検出できなかったミュータントは、テストが足りないのか、コードが要らないのかを考えます。数字を満たすためだけのテストは書きません。手順は`node_modules/@mizchi/mutator/skills/mutation-test-loop/SKILL.md`にあります
- どんな入力でも振る舞いが変わらない等価ミュータントだけを、`pnpm exec mutator accept <key> --reason <理由>`で`mutator.accepted.json`に記録します。キーは`pnpm exec mutator --reporter agent`の`gaps[].key`にあります

### やめるとき

次を消し、`pnpm remove @mizchi/mutator`を実行します。

- `package.json`の`mutation`と`mutation:diff`
- `.github/workflows/ci.yml`の`Mutation tests (changed lines)`と`fetch-depth: 0`、`.github/workflows/mutation.yml`の`Mutation tests (all)`
- `scripts/lint/no-suppress/rule.ts`の`mutator-disable`と`Stryker disable`、そのテストとREADMEの記述（残しても害はない）
- `mutator.config.json`と`mutator.accepted.json`
- `.mutator`の除外（`.gitignore`、`.oxlintrc.json`、`.rumdl.toml`、`.fallowrc.json`、`scripts/lint/shared/files.ts`）
- `AGENTS.md`の完了の条件、`docs/design.md`、このREADMEにあるミューテーションテストの記述

## Web版をやめるとき

`package.json`の`browser`、`scripts/build.ts`のWeb版の出力、`src/entrypoints/web`、`playwright.config.ts`の`web`プロジェクトを消します。Node.jsの組み込みモジュールは`src/layers/node`の中でだけ使う、という境界は残しておくと、後でWeb版に戻しやすくなります。

## リリース

`package.json`の`version`を上げ、`v`で始まる同じ版のタグを付けてpushすると、`.vsix`がReleaseに添付されます。Marketplaceには公開しません。

## 文書

- [docs/review-run-format.md](docs/review-run-format.md): レビュー結果の保存形式
- [docs/design.md](docs/design.md): 設計と、採用しなかったもの
- [docs/lint-history.md](docs/lint-history.md): lintの設定を既定から変えた理由
- [AGENTS.md](AGENTS.md): AIエージェント向けの指示
