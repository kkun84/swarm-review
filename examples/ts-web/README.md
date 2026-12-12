# TypeScriptのWeb画面(ts-web)

Reactで書いた利用者を検索する画面を、3つの観点でレビューするサンプルです。`.tsx`のレビューと、画面の観点(アクセシビリティ)を試せます。

`package.json`と`tsconfig.json`は置いていません。レビューの対象として読むためのコードで、ビルドはできません。

## 中身

```text
ts-web/
  review-criteria/
    type-safety.md          型の安全性
    accessibility.md        アクセシビリティ
    async.md                非同期処理
  src/
    api.ts                  型の安全性と非同期処理
    components/
      UserSearch.tsx        3つの観点の問題を全部含む
      Avatar.tsx            型の安全性とアクセシビリティ
      Button.tsx            問題の無いファイル
```

## 試し方

`examples/ts-web`フォルダをワークスペースとして開きます。

| 試すこと           | チャットで送るもの                            |
| ------------------ | --------------------------------------------- |
| フォルダのレビュー | `/swarm-review src`                           |
| ファイルのレビュー | `/swarm-review src/components/UserSearch.tsx` |

## 出るはずの指摘

| 観点            | ファイル                        | 行     | 内容                                                                          |
| --------------- | ------------------------------- | ------ | ----------------------------------------------------------------------------- |
| `type-safety`   | `src/api.ts`                    | 9〜10  | `response.json()`の`any`を、形を確かめずに`as User[]`で決め付けている         |
| `type-safety`   | `src/components/UserSearch.tsx` | 13     | `find`の結果に`!`を付けている。一致する人がいないと18行目で落ちる             |
| `type-safety`   | `src/components/Avatar.tsx`     | 4      | `undefined`になりうる`avatarUrl`を`as string`で決め付けている                 |
| `async`         | `src/api.ts`                    | 8      | `response.ok`を確かめず、エラーの応答を成功として扱う                         |
| `async`         | `src/api.ts`                    | 14     | `fetch`のPromiseを`await`も`catch`もしていない                                |
| `async`         | `src/components/UserSearch.tsx` | 9〜11  | 入力が変わっても前の検索を取り消さず、古い応答で新しい結果を上書きしうる      |
| `async`         | `src/components/UserSearch.tsx` | 10     | `then`だけで`catch`が無い                                                     |
| `accessibility` | `src/components/UserSearch.tsx` | 17     | 入力欄にラベルが無い。`placeholder`だけ                                       |
| `accessibility` | `src/components/UserSearch.tsx` | 24〜26 | `div`の`onClick`で、キーボードで操作できない。`★`だけで意味が読み上げられない |
| `accessibility` | `src/components/Avatar.tsx`     | 4      | `img`に`alt`が無い                                                            |

`src/components/Button.tsx`には指摘が出ないはずです。

## 確かめやすいこと

- 1つの行に複数の観点の指摘が重なった時(`api.ts`の8〜10行、`Avatar.tsx`の4行)に、履歴ビューでどう見えるか
- `async`の観点が、読み込み中の表示が無いことを指摘していないか。観点ファイルで「指摘しないもの」にしてある
