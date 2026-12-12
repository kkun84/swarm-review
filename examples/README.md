# 動作確認用のサンプル

Swarm Reviewのスキルと履歴ビューを試すためのサンプルです。レビュー観点4件と、それぞれの観点に当たる問題をわざと入れたPythonのコードがあります。出るはずの指摘を下の表にまとめたので、エージェントの見落としや、観点の外の指摘も確かめられます。

## 中身

```text
examples/
  review-criteria/           観点フォルダ。1ファイルが1観点
    naming.md                命名
    error-handling.md        エラー処理
    resource.md              リソースの解放
    security/sql-injection.md  SQLインジェクション。サブフォルダの観点のidは security/sql-injection になる
  src/inventory/             ファイルとフォルダのレビューの対象
    repository.py            4観点の問題を全部含む
    report.py                命名、エラー処理、リソースの問題を含む
    money.py                 問題の無いファイル。結果では snapshotStored が false になる
  diff/v1/inventory/         差分レビューの変更前
  diff/v2/inventory/         差分レビューの変更後
```

## 試し方

`examples`フォルダをVS Codeのワークスペースとして開くと、観点フォルダが既定の`review-criteria`になるので、観点を指定せずに試せます。

| 試すこと           | チャットで送るもの                                 |
| ------------------ | -------------------------------------------------- |
| ファイルのレビュー | `/swarm-review src/inventory/report.py`            |
| フォルダのレビュー | `/swarm-review src`                                |
| 差分のレビュー     | `/swarm-review diff/v1 diff/v2 の差分`             |
| 観点を絞る         | `/swarm-review src 観点はreview-criteria/security` |

リポジトリの最上位のフォルダを開いたまま試す時は、パスに`examples/`を付け、観点フォルダを依頼に書きます。例: `/swarm-review examples/src 観点はexamples/review-criteria`。

結果はワークスペースの`.review-history`に保存されます。リポジトリの`.gitignore`で除外してあります。

## 出るはずの指摘

行番号は、各ファイルの1行目を1とします。エージェントによって範囲の取り方や件数が少し変わることがあります。

### フォルダのレビュー(`src`)

| 観点                     | ファイル                      | 行     | 内容                                                   |
| ------------------------ | ----------------------------- | ------ | ------------------------------------------------------ |
| `naming`                 | `src/inventory/repository.py` | 30     | `x`は何を入れているかわからない                        |
| `naming`                 | `src/inventory/report.py`     | 8      | 1文字の名前`f`                                         |
| `naming`                 | `src/inventory/report.py`     | 17     | `tmp2`は役割が読み取れない                             |
| `error-handling`         | `src/inventory/repository.py` | 25〜26 | 例外を捕まえて`pass`で捨てている                       |
| `error-handling`         | `src/inventory/report.py`     | 28〜30 | ログに書くだけで`None`を返し、成功と区別できない       |
| `resource`               | `src/inventory/repository.py` | 10〜13 | `execute`で例外が起きると接続が閉じられない            |
| `resource`               | `src/inventory/report.py`     | 8〜13  | `open()`を`with`で使っていない                         |
| `security/sql-injection` | `src/inventory/repository.py` | 11     | f文字列で`name`をSQLに埋め込んでいる                   |
| `security/sql-injection` | `src/inventory/repository.py` | 18     | `ORDER BY`の列名を、許可した値で確かめずに連結している |

`src/inventory/money.py`には指摘が出ないはずです。

### 差分のレビュー(`diff/v1`と`diff/v2`)

| 観点                     | ファイル                  | 側     | 行     | 内容                                             |
| ------------------------ | ------------------------- | ------ | ------ | ------------------------------------------------ |
| `naming`                 | `inventory/repository.py` | after  | 15     | 1文字の名前`d`                                   |
| `security/sql-injection` | `inventory/repository.py` | after  | 15     | `LIKE`の条件にf文字列で`keyword`を埋め込んでいる |
| `resource`               | `inventory/export.py`     | after  | 5〜7   | `open()`を`with`で使っていない                   |
| `error-handling`         | `inventory/legacy.py`     | before | 4〜5   | `except:`で全ての例外を捕まえ、0を返している     |
| `resource`               | `inventory/repository.py` | before | 10〜13 | 変更前の`find_by_name`。変更後で直っている       |
| `security/sql-injection` | `inventory/repository.py` | before | 11     | 変更前の`find_by_name`。変更後で直っている       |

`repository.py`は変更、`export.py`は追加、`legacy.py`は削除のファイルです。変更前の側の指摘は、変更後で直った問題なので、エージェントによっては出しません。

## 確かめやすいこと

- 観点の外の指摘が混ざらないか。例えば、命名の観点のサブエージェントが、SQLインジェクションを指摘していないか
- 観点ファイルの「指摘しないもの」が守られるか。例えば、内包表記の`i`、`n`、`s`と、`except ... as e`の`e`が命名で指摘されていないか
- 履歴ビューで、レビュー後に元のファイルを編集しても、指摘の位置がずれないか
- 差分ビューで、変更前と変更後の両方に指摘が出るか
