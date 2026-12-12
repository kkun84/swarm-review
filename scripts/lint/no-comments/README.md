# no-comments

TypeScriptとJavaScriptのソースにコメントが無いかを検査します。

- 対象: `.ts`、`.tsx`、`.mts`、`.cts`、`.js`、`.jsx`、`.mjs`、`.cjs`。JSDocとテストのファイルも含みます
- 対象外: JSONC、YAML、Pkl、Nix、TOMLなどの設定ファイル、Markdown、ビルドで作るスキルの書き出しスクリプト(`skills/swarm-review/scripts/`)、レビューを試すためのサンプル(`examples/`)、ほかのリポジトリから写したanti-slop(`tools/oxlint/anti-slop/`)
- 実行: `node scripts/lint/no-comments/cli.ts`
- 実装: [rule.ts](./rule.ts)、[cli.ts](./cli.ts)

コメントの検出はoxc-parserの構文解析で行います。文字列、テンプレートリテラル、正規表現の中の`//`や`/*`は検出しません。シェバン(`#!`)はコメントとして扱いません。構文解析に失敗したファイルは、検査できないので違反にします。

## 経緯

- コメントで補っていた情報は、名前、型、モジュールの分け方、テストで表すと決めて、一律に禁止しました。コードの意図はコードから読めるようにします。
- 設計の理由などは残さないと決めました。既存のコメントは、追加した時に一括で消しました。
- `examples/`は、レビューの対象として読むサンプルで、このリポジトリのコードではないので外しました。利用者のコードに似せるため、コメントを書くことがあります。
- `tools/oxlint/anti-slop/`は、上流との差分を比べられるよう書き換えないので外しました。`scripts/lint/shared/files.ts`で外しているので、ほかの検査の対象にも入りません。
- `no-suppress`も残しています。設定ファイルの抑止コメントは、`no-suppress`だけが検出します。
