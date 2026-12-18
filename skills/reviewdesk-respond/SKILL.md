---
name: reviewdesk-respond
description: swarm-reviewのレビュー結果の指摘のうち、対応を求めるものをソースコードで直し、何をしたかを結果ファイルに返信として書き足す。利用者が/reviewdesk-respondを送った時だけ使う。
argument-hint: "[結果ファイル]"
disable-model-invocation: true
---

# reviewdesk-respond

レビューの結果ファイルを読み、直すべき指摘を直して、指摘ごとに何をしたかを返信として結果ファイルに書き足す。結果ファイルを読むのも書くのも、書き出しスクリプトだけを使う。結果ファイルを直接編集しない。

## 用語

- 結果ファイル: swarm-reviewが履歴フォルダ(既定は`.review-history`)に保存した`<実行ID>.reviewdesk.sarif`
- ワークスペース: 結果ファイルの履歴フォルダがあるフォルダ。スクリプトはここを作業ディレクトリにして動かす
- 書き出しスクリプト: このSKILL.mdと同じフォルダの`scripts/reviewdesk.mjs`。Node.jsで動き、依存パッケージは要らない
- 状態: 指摘ごとの`open`(オープン)、`completed`(完了としてクローズ)、`not_planned`(予定なしとしてクローズ)。GitHubのissueと同じ。`not_planned`には理由が付く

## 手順

### 結果ファイルを決める

利用者が結果ファイルを指定したら、それを使う。指定が無ければ、ワークスペースの`.review-history`の中で最も新しい`.reviewdesk.sarif`を使い、どれを使うかを利用者に伝えてから始める。

### 指摘を読む

```sh
node <このスキルのフォルダ>/scripts/reviewdesk.mjs findings <結果ファイル>
```

`findings`の出力はJSONで、`ok`が`true`なら次の値を持つ。

- `resultFile`: 読んだ結果ファイル
- `open`: 対応を求める指摘の件数
- `findings[]`: 指摘ごとの値
  - `guid`: 指摘のID。返信を書く時に使う
  - `file`: レビューした時のファイルのパス
  - `workspaceFile`: ワークスペースの中で直すファイルのパス。無い時は下の「直すファイル」に従う
  - `startLine`、`endLine`: レビューした時の行。`endLine`は指摘が覆う最後の行
  - `criterion`: 指摘を付けた観点の識別子
  - `level`: 重さ。`error`、`warning`、`note`
  - `message`: 指摘の文
  - `fix`: 修正案。無い指摘もある。下の「修正案」を参照
  - `state`: 状態
  - `reason`: 予定なしとしてクローズした理由。状態が`not_planned`の時だけ入る
  - `requiresAction`: 対応を求める指摘か。`error`か`warning`で、状態が`open`の時に`true`
  - `anchor`: 今のファイルでの指摘の位置。下の「今のファイルとの対応」を参照
  - `replies[]`: これまでの返信。利用者が書いた方針(直し方の指定、`note`を直してほしいなど)を含む。各返信の形は、下の`reply`の出力の`reply`と同じ

`findings`と`reply`の終了コードは、成功が0、結果ファイルの読み書きに失敗した場合や返信が拒否された場合が1、引数の誤りが2である。どの場合も、出力はJSONで、`ok`が`false`なら`error`に理由が入る。

### 今のファイルとの対応

`anchor`は、レビューした時のファイルと今の`workspaceFile`を行ごとに比べた結果。`workspaceFile`が無い指摘には付かない。

- `kind`が`current`: 指摘の行はレビューした時から変わっていない。今の行は`anchor`の`startLine`から`endLine`
- `kind`が`outdated`: 指摘の行が変わったか消えた(古い指摘)
- `kind`が`deleted`: `workspaceFile`が今は無い(古い指摘)

### 修正案

`fix`は、レビューした時のファイルの`startLine`から`endLine`までの行を、`lines`の行に置き換える案。`description`はその説明。`lines`が空の配列なら、その行を消す案。

修正案は直し方の候補で、そのまま当てはまるとは限らない。`anchor`の`kind`が`current`なら、今のファイルの`anchor`の行を`lines`に置き換えればよい。ただし、置き換えた後のコードが指摘を直しているか、周りのコードと合っているかを読んで確かめる。合わない所は直し方を変える。修正案に従わずに直した時は、その理由も返信に書く。

### 直す指摘を選ぶ

次の指摘を直す。

- `requiresAction`が`true`の指摘
- `level`が`note`で状態が`open`の指摘のうち、利用者が返信か依頼の文で直すよう求めたもの

状態が`completed`か`not_planned`の指摘は直さない。古い指摘(`anchor`の`kind`が`outdated`か`deleted`)も直さず、今のコードを読んで分かったこと(もう直っている、別の所へ移ったなど)を返信する。状態は変えない。利用者の返信に直し方の指定があれば、それに従う。

### 直すファイル

`workspaceFile`があれば、そのファイルの`anchor`の行を直す。

`workspaceFile`が無いのは、変更後をコミットかリビジョンにした差分のレビューの時。この時は、リポジトリの最上位のフォルダから`file`と同じパスにあるファイルを直す。レビューした時から変わっていることがあるので、指摘の内容に当たるコードを今のファイルで探してから直す。

### 直す

指摘1件ごとに、直すか、直さずに残すかを決める。

- 直した: 何をどう直したかを1〜2文で返信し、状態を`completed`にする
- 直せない、または直すと危ない(動きが大きく変わる、他の所への影響を確かめられない、利用者の判断が要るなど): 直さず、その理由を返信する。状態は変えず`open`のまま残す
- 今のコードに指摘の内容が見当たらない: 直さず、今のコードを読んで分かったことを返信する。状態は変えない

返信は次のとおり書く。`--agent`を必ず付ける。

```sh
node <このスキルのフォルダ>/scripts/reviewdesk.mjs reply --finding <guid> --author <このエージェントの名前> --agent --state completed --message <何をしたか> <結果ファイル>
node <このスキルのフォルダ>/scripts/reviewdesk.mjs reply --finding <guid> --author <このエージェントの名前> --agent --message <直さなかった理由> <結果ファイル>
```

`reply`の出力は、`ok`が`true`なら次の値を持つ。

- `resultFile`: 書き足した結果ファイル
- `open`: 返信の後の、対応を求める指摘の件数
- `guid`: 返信した指摘のID
- `reply`: 書いた返信。結果ファイルと同じ形
  - `id`: 返信のID。書き出しスクリプトが乱数で作るUUID
  - `timeUtc`: 書いた時刻
  - `author`: 書いた人。`name`と、人なら`person`、エージェントなら`agent`の`kind`を持つ
  - `message`: 文。`text`を持つ
  - `state`: 状態を変えた返信だけが持つ、変えた先の状態

`--state not_planned`は使わない。予定なしとしてクローズすると決めるのは利用者だけ。付けると返信は書かれず、出力の`ok`が`false`になる。現在の状態から遷移できない状態に変更しようとした時(`completed`の指摘をもう一度`completed`にするなど)と、今の時刻がその指摘の最後の返信の時刻より前の時も同じ。`ok`が`false`の時は`error`の理由を読み、`findings`で今の状態を確かめ直す

### 終える

コミットはしない。利用者が直した結果をまとめて差分で確かめてからコミットする。

最後に、チャットで次を伝える。

- 直した指摘の一覧(ファイル、行、何を直したか)
- 残した指摘の一覧(ファイル、行、残した理由)
- 結果ファイルのパス
