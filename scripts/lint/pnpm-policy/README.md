# pnpm-policy

pnpmの供給網対策の設定が、消されたり緩められたりしていないかを検査します。

- 対象: `pnpm-workspace.yaml`、`package.json`、`.npmrc`、`package.json`のscriptsと`lefthook.yml`とワークフローのコマンド
- 実行: `node scripts/lint/pnpm-policy/cli.ts`
- 実装: [rule.ts](./rule.ts)、[cli.ts](./cli.ts)

## 守る設定

| 設定                 | 値               | 理由                                                                                          |
| -------------------- | ---------------- | --------------------------------------------------------------------------------------------- |
| `minimumReleaseAge`  | 10080以上        | 公開から7日未満のバージョンを入れない。乗っ取られたバージョンは数日で取り下げられることが多い |
| `engineStrict`       | `true`           | `engines`のNode.jsとpnpmのバージョンを強制する                                                |
| `trustPolicy`        | `no-downgrade`   | 以前より信頼の低い方法で公開されたバージョンを拒む                                            |
| `blockExoticSubdeps` | `true`           | 依存の依存がGitやURLから入るのを拒む                                                          |
| `allowBuilds`        | 下の表のみ`true` | インストールスクリプトを動かすパッケージを限る                                                |

`package.json`の`dependencies`、`devDependencies`、`optionalDependencies`と、`pnpm-workspace.yaml`の`overrides`のバージョンは、`1.2.3`の形で完全に固定します。`^`や`~`の範囲を書くと、ロックファイルを作り直した時に、検証していないバージョンが入るためです。

コマンドの`--config.<key>`、`--no-frozen-lockfile`などで、設定を一時的に上書きすることも禁止します。

## インストールスクリプトを許すパッケージ

今はありません。

lefthookは`false`にしています。インストールスクリプトは`lefthook install`を実行するだけで、`pnpm install`の`prepare`が同じことをするためです。本体のバイナリは、`optionalDependencies`のプラットフォームごとのパッケージから入ります。

`@vscode/vsce-sign`は`false`にしています。署名はMarketplaceへの公開で使うもので、この雛形は公開しないためです。

## 経緯

- インストールが通らないとき、設定を緩めて通すのは手軽ですが、供給網対策が黙って外れます。設定はコマンドの引数でも上書きできるので、引数も検査します。
- `trustPolicy: no-downgrade`がlefthook 2.2.2を拒み、2.2.1に留めていました。フックの管理を一度hkに移しましたが、開発環境をNixだけにするため、lefthookに戻しました。2.2.4は`trustPolicy`を通ります。
