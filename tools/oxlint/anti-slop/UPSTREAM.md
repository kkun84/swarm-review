# anti-slopの写し

[anti-slop](https://github.com/dmmulroy/anti-slop)のoxlintのJSプラグインを、npmのパッケージではなく、このディレクトリに写して使います。上流がnpmにパッケージを公開しておらず、写して使う形を前提にしているためです。

- 上流のコミット: `63dbb09f73438e550a6991dc6d778f979ffbf183`
- 写した元: 上流の`skills/install-anti-slop/assets/anti-slop/`。上流の`src/`からテストのファイル(`*.test.ts`)を除いたものと同じ内容です
- `LICENSE`: 上流のリポジトリの直下のMITライセンスをそのまま置いています。`vendor/eslint-stylistic/`には、ESLint Stylisticのライセンスと、その写しの記録が上流のまま入っています
- 読み込み: `.oxlintrc.json`の`jsPlugins`が、汎用のルールを`index.ts`から、Effect用のルールを`effect/index.ts`から読みます。ルールが使う`@oxlint/plugins`は、oxlintと同じバージョンに固定しています

## 写しに手を入れない

上流との差分を比べられるよう、このディレクトリのファイルは書き換えません。このリポジトリのoxlint、oxfmt、fallow、`scripts/lint/`の検査はこのディレクトリを対象から外しています。カバレッジ、ミューテーションテスト、`.vsix`の中身にも入りません。どのルールを使い、どのルールを外したかと、その理由は[docs/lint-history.md](../../../docs/lint-history.md)にあります。

## 更新の仕方

1. 上流の新しいコミットを取得し、`skills/install-anti-slop/assets/anti-slop/`の中身でこのディレクトリを置き換える。`LICENSE`とこのファイルは残す
2. このファイルのコミットを書き換える
3. 増えたルールと変わったルールを`.oxlintrc.json`に反映し、`pnpm check`を通す
