# レビュー結果の保存形式

レビューの実行1回分を、履歴ルートの直下の1つのディレクトリに保存する。中身は、SARIF 2.1.0の`results.sarif`である。指摘の付いたファイルの中身(スナップショット)も、`results.sarif`の`artifacts[].contents.text`に入れる。

この形式で書いた実行は、Swarm Reviewの履歴ビューで読み取り専用で見られる。書き手は、Swarm Reviewのスキル、他の拡張機能、自作の道具のどれでもよい。実装は`src/core/review-run.ts`(書き出し)と`src/core/parse-run.ts`(読み込みと検証)にある。

形式の版(`formatVersion`)は1である。

## ディレクトリ

```text
<履歴ルート>/                       既定は .review-history(設定 swarmReview.historyFolder)
  20261211T081300Z-3fa9/            実行ID。UTCの開始時刻 + 16進4桁の乱数
    results.sarif                   最後に書く。これがある実行だけを完成とみなす
    criteria/<パス>.md              使ったレビュー観点ファイルのコピー
    replies/                        予約。今の読み手と書き手は触れない
```

- 実行IDは名前の順が時刻の順になる。同じ秒に2つ始めても、乱数で区別する
- `results.sarif`の無いディレクトリは、未完成の実行として扱う。書き手は`results.sarif.tmp`に書いてから`results.sarif`に名前を変える
- 読み手は、実行ディレクトリの中の知らないファイルとディレクトリを無視する。Swarm Reviewのスキルは、レビュー中の作業状態を`.work/`に置き、完成時に消す
- スナップショットは、指摘の付いたテキストファイルだけを`artifacts`に入れる。差分のレビューで、変更したファイルに指摘があれば、その変更の変更前と変更後の両方を入れる
- `artifacts[].location.uri`は、パスのレビューでは`snapshot/<パス>`、差分のレビューでは`snapshot/before/<パス>`か`snapshot/after/<パス>`とする
- パスは百分率符号化(`%20`など)をしない。ファイル名をそのまま`/`でつなぐ。SARIFの`uri`はURI参照だが、この形式では読み手も書き手も文字列のまま比べる
- 読み手は、履歴ルートの直下のディレクトリを全て実行として扱う。履歴ルートに他のディレクトリを置かない
- 履歴ルートはバージョン管理に入れない(SVNは`svn:ignore`、gitは`.gitignore`)。人に渡す時は、実行ディレクトリを丸ごと渡す

## 必須の項目

読み手は次の項目が無い、または型が違う実行を拒む。表に無い項目は省略してよい。

| 項目                                                        | 型                         | 必須か          | 省略時     |
| ----------------------------------------------------------- | -------------------------- | --------------- | ---------- |
| `version`                                                   | `"2.1.0"`                  | 必須            |            |
| `runs`                                                      | 要素1つの配列              | 必須            |            |
| `columnKind`                                                | `"utf16CodeUnits"`         | 必須            |            |
| `tool.driver.name`                                          | 空でない文字列             | 必須            |            |
| `tool.driver.version`                                       | 文字列                     | 任意            | 空の文字列 |
| `tool.driver.rules[].id`                                    | 空でない文字列             | 必須            |            |
| `tool.driver.rules[].name`                                  | 文字列                     | 任意            | `id`       |
| `tool.driver.rules[].properties.reviewRun.criteriaSnapshot` | 相対パス                   | 必須            |            |
| `tool.driver.rules[].properties.reviewRun.completed`        | 真偽値                     | 任意            | `true`     |
| `invocations[0].startTimeUtc`、`endTimeUtc`                 | 空でない文字列             | 必須            |            |
| `invocations[0].executionSuccessful`                        | 真偽値                     | 必須            |            |
| `artifacts[].location.uri`                                  | 相対パス                   | 必須            |            |
| `artifacts[].contents.text`                                 | 文字列                     | 必須            |            |
| `artifacts[].properties.reviewRun.originalPath`             | 空でない文字列             | 必須            |            |
| `results[].guid`、`ruleId`                                  | 空でない文字列             | 必須            |            |
| `results[].level`                                           | `error`、`warning`、`note` | 任意            | `warning`  |
| `results[].message.text`                                    | 文字列                     | 必須            |            |
| `results[].message.markdown`                                | 文字列                     | 任意            | `text`     |
| `results[].locations[0].physicalLocation.artifactLocation`  | `uri`と`index`             | 必須            |            |
| `results[].locations[0].physicalLocation.region.startLine`  | 1以上の整数                | 必須            |            |
| `properties.reviewRun.formatVersion`                        | `1`                        | 必須            |            |
| `properties.reviewRun.kind`                                 | `paths`、`diff`            | 必須            |            |
| `properties.reviewRun.targets`                              | 文字列の配列               | `paths`では必須 |            |
| `properties.reviewRun.before.path`、`after.path`、`pairs`   | 差分のレビューの項目       | `diff`では必須  |            |

## results.sarifの例

```json
{
  "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
  "version": "2.1.0",
  "runs": [
    {
      "tool": {
        "driver": {
          "name": "swarm-review",
          "version": "0.1.0",
          "rules": [{ "id": "naming", "name": "命名規則", "properties": { "reviewRun": { "criteriaSnapshot": "criteria/naming.md" } } }]
        }
      },
      "invocations": [
        { "executionSuccessful": true, "startTimeUtc": "2026-12-11T08:13:00.000Z", "endTimeUtc": "2026-12-11T08:21:40.000Z" }
      ],
      "columnKind": "utf16CodeUnits",
      "artifacts": [
        {
          "location": { "uri": "snapshot/src/app/main.c" },
          "roles": ["analysisTarget"],
          "contents": { "text": "int main(void) {\n  int tmp2 = 0;\n  return tmp2;\n}\n" },
          "properties": { "reviewRun": { "originalPath": "src/app/main.c" } }
        }
      ],
      "results": [
        {
          "guid": "0b0f6c1e-6f0a-4f6e-9a54-0d5a3c1f7e21",
          "ruleId": "naming",
          "ruleIndex": 0,
          "level": "warning",
          "message": { "text": "変数名tmp2は役割が読み取れない。", "markdown": "変数名tmp2は役割が読み取れない。" },
          "locations": [
            {
              "physicalLocation": {
                "artifactLocation": { "uri": "snapshot/src/app/main.c", "index": 0 },
                "region": { "startLine": 2, "startColumn": 7, "endColumn": 11 }
              }
            }
          ]
        }
      ],
      "properties": { "reviewRun": { "formatVersion": 1, "kind": "paths", "targets": ["src/app"] } }
    }
  ]
}
```

## 各項目

| 項目                                                 | 決まり                                                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runs`                                               | 要素は1つだけ                                                                                                                                                                        |
| `tool.driver.rules[]`                                | レビュー観点1件につき1要素。`id`は観点フォルダからの相対パスから`.md`を除いたもの。`name`は観点ファイルの最初の見出し。`properties.reviewRun.criteriaSnapshot`は観点ファイルのコピー |
| `tool.driver.rules[].properties.reviewRun.completed` | その観点のレビューを終えたか。省略時は`true`。途中で保存した実行では、終えていない観点を`false`にする                                                                                |
| `invocations[0]`                                     | 開始と終了のUTC時刻。全ての観点を終えていなければ`executionSuccessful: false`                                                                                                        |
| `columnKind`                                         | `utf16CodeUnits`。VS Codeの`Position.character`と同じ単位                                                                                                                            |
| `artifacts[]`                                        | 指摘の付いたファイル。1要素が1つのスナップショット                                                                                                                                   |
| `artifacts[].location.uri`                           | スナップショットの名前。相対パスの形で書くが、ファイルは置かない。区切りは`/`。絶対パス、スキーム付きのURI、`..`、`.`、空の区間、`\`を含むものは読み手が拒む                         |
| `artifacts[].contents.text`                          | 元のファイルの中身。書き手はUTF-8として読んで入れる                                                                                                                                  |
| `artifacts[].properties.reviewRun.originalPath`      | 元のファイルのパス。パスのレビューではワークスペースからの相対パス、差分のレビューではその側の状態のフォルダからの相対パス                                                           |
| `results[].guid`                                     | UUID。必須。将来の返信がこの値で指摘を指す。実行の中で重複してはならない(大文字と小文字は区別しない)                                                                                 |
| `results[].ruleId`                                   | `tool.driver.rules[]`のどれかの`id`。`ruleIndex`は読み手が使わない                                                                                                                   |
| `results[].level`                                    | `error`、`warning`、`note`のどれか。省略時は`warning`                                                                                                                                |
| `results[].message`                                  | `text`は必須。`markdown`があれば読み手はそちらを表示する                                                                                                                             |
| `results[].locations`                                | 要素は1つだけ。`artifactLocation.index`は`artifacts`の添字で、`uri`はその要素の`uri`と同じ                                                                                           |
| `region`                                             | 行と列は1始まり。`endColumn`は範囲の最後の文字の次の列。`startColumn`が無ければ行頭から、`endColumn`が無ければ終了行の末尾まで。`endLine`が無ければ`startLine`と同じ                 |
| `run.properties.reviewRun`                           | 独自項目の置き場。`formatVersion`は1。`kind`は`paths`か`diff`。`targets`は、パスのレビューで頼まれた対象                                                                             |

SARIFの`region`とVS Codeの`Range`の変換は、行と列からそれぞれ1を引くだけである(`src/core/position.ts`)。

## 差分のレビュー

```json
"properties": {
  "reviewRun": {
    "formatVersion": 1,
    "kind": "diff",
    "before": { "path": ".review-history/20261211T081300Z-3fa9/.work/before", "label": "main (a1b2c3d)" },
    "after": { "path": "", "label": "作業ツリー" },
    "pairs": [
      { "status": "modified", "before": 0, "after": 1 },
      { "status": "renamed", "before": 2, "after": 3 },
      { "status": "added", "before": null, "after": 4 }
    ]
  }
}
```

- `before`と`after`は、比べた2つの状態。`path`はレビューした時のフォルダのワークスペースからの相対パスで、空の文字列はワークスペースを表す。`label`は人が読むための名前で、省略できる
- `pairs`は、スナップショットを置いた変更の組。`before`と`after`は`artifacts`の添字で、無い側は`null`。`status`は`added`、`deleted`、`modified`、`renamed`、`copied`のどれかで、`added`は`after`だけ、`deleted`は`before`だけ、他は両方を持つ。書き手は、変更後のファイルに指摘が付いた組だけを置くので、`deleted`の組を置かない。読み手は`deleted`の組を受け入れるが、表示しない
- `before`が指す`artifacts`の`uri`は`snapshot/before/`で、`after`が指す`uri`は`snapshot/after/`で始まらなければならない
- 変更後の同じファイルは、2つ以上の組に現れない。変更前の同じファイルは、コピーの元として複数の組に現れてよい
- 差分のレビューでは、全ての`artifacts[].location.uri`が`snapshot/before/`か`snapshot/after/`で始まる。どちらの側かは、この接頭辞で分かる
- 指摘は、変更後のファイル(`snapshot/after/`)だけを指す。変更前のファイルは、差分として並べて見せるためだけに置く
- 指摘は、どの組にも無いファイル(変更していないファイル)を指してもよい。読み手は、組にあるファイルは差分として、組に無いファイルは1つの文書として開く

## 読み手の検証規則

次のどれかに反する実行は開かず、履歴ビューに理由を表示する。

1. `version`が`2.1.0`で、`runs`の要素が1つ
2. `reviewRun.formatVersion`が1。2以上は「新しい形式」と表示する
3. 「必須の項目」の表の項目が揃い、型が合う
4. 全ての`results[]`に1つの`locations`があり、`guid`がUUIDで、`ruleId`が`rules`にある
5. `rules[].id`、`artifacts[].location.uri`、`results[].guid`がそれぞれ重複しない
6. `artifactLocation.index`が`artifacts`の範囲内で、`uri`が一致する
7. 全ての`uri`が、実行ディレクトリの中を指す相対パスの形をしている
8. `region`の行と列が1以上で、開始が終了より後ろにない
9. 差分のレビューでは、「差分のレビュー」の節の決まりに合う

スナップショットの行数を超える位置は、その指摘だけを「位置がファイルの外」と添えて先頭行に表示する。LLMが書いた位置は外れることがあるので、実行全体は拒まない。

## 返信用に確保する場所

`replies/<results[].guid>/<UTC時刻>-<乱数>.json`を返信1件の置き場として予約する。今の読み手と書き手は`replies/`に触れない。
