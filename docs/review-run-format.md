# レビュー結果の保存形式

レビューの実行1回分を、履歴ルートの直下の1つのディレクトリに保存する。中身は、SARIF 2.1.0の`results.sarif`である。指摘の付いたファイルの中身(スナップショット)も、`results.sarif`の`artifacts[].contents.text`に入れる。

この形式で書いた実行は、Swarm Reviewの履歴ビューで読み取り専用で見られる。書き手は、Swarm Reviewのスキル、他の拡張機能、自作の道具のどれでもよい。実装は`src/core/review-run.ts`(書き出し)と`src/core/parse-run.ts`(読み込みと検証)にある。

情報はSARIFの標準の項目に置く。標準に置き場の無いものだけを、独自の項目`properties.reviewRun`に置く。独自の項目は次の3つだけである。

- `runs[0].properties.reviewRun.formatVersion`: この形式のバージョン。今は1
- `runs[0].properties.reviewRun.baseRevision`: 差分のレビューで比べた変更前のリビジョン。差分のレビューでは必ず書く。SARIFの`versionControlProvenance`はレビューしたファイルのリビジョンを書く項目で、比べた先のリビジョンを書く項目が無い。形は`versionControlProvenance`の要素(versionControlDetails)から`mappedTo`を除いたもの
- `artifacts[].properties.reviewRun.previous`: 名前を変えたファイルとコピーしたファイルの、変更前のパス。SARIFの`roles`は`renamed`を表せるが、元の名前を書く項目が無い

## ディレクトリ

```text
<履歴ルート>/                       既定は .review-history(設定 swarmReview.historyFolder)
  20261211T081300Z-3fa9/            実行ID。UTCの開始時刻 + 16進4桁の乱数
    results.sarif                   最後に書く。これがある実行だけを完成とみなす
    replies/                        予約。今の読み手と書き手は触れない
```

- 実行IDは名前の順が時刻の順になる。同じ秒に2つ始めても、乱数で区別する
- `results.sarif`の無いディレクトリは、未完成の実行として扱う。書き手は`results.sarif.tmp`に書いてから`results.sarif`に名前を変える
- 読み手は、実行ディレクトリの中の知らないファイルとディレクトリを無視する。Swarm Reviewのスキルは、レビュー中の作業状態(観点ファイルのコピーを含む)を`.work/`に置き、完成時に消す
- スナップショットは、指摘の付いたテキストファイルだけを`artifacts`に入れる。差分のレビューで、変更したファイルに指摘があれば、その変更の変更前と変更後の両方を入れる
- 読み手は、履歴ルートの直下のディレクトリを全て実行として扱う。履歴ルートに他のディレクトリを置かない
- 履歴ルートはバージョン管理に入れない(SVNは`svn:ignore`、gitは`.gitignore`)。人に渡す時は、実行ディレクトリを丸ごと渡す

## ファイルの場所

ファイルは`artifactLocation`の`uri`と`uriBaseId`の組で指す(SARIF 2.1.0 §3.4)。

| レビュー       | `uriBaseId`                       | `uri`                                |
| -------------- | --------------------------------- | ------------------------------------ |
| パスのレビュー | `%SRCROOT%`(ワークスペース)       | ワークスペースからの相対パス         |
| 差分のレビュー | `BEFORE`(変更前)か`AFTER`(変更後) | その側の状態のフォルダからの相対パス |

- `uri`は相対参照で、区切りは`/`。区切りの間の各部分をパーセントエンコードする(`a b.c`は`a%20b.c`、`日本語`は`%E6%97%A5%E6%9C%AC%E8%AA%9E`)。読み手は戻してから比べる
- 絶対パス、`..`、`.`、空の区間、`\`、`?`、`#`、`:`、デコードした結果に`/`か`\`を含む区間は、読み手が拒む。ファイル名の`:`は`%3A`と書く
- ワークスペースそのものは`./`と書く
- `%SRCROOT%`は`originalUriBaseIds`に宣言しない。読み手がワークスペースのフォルダとして解決する

## 必須の項目

読み手は次の項目が無い、または型が違う実行を拒む。表に無い項目は省略してよい。

| 項目                                                       | 型                          | 必須か             | 省略時                 |
| ---------------------------------------------------------- | --------------------------- | ------------------ | ---------------------- |
| `version`                                                  | `"2.1.0"`                   | 必須               |                        |
| `runs`                                                     | 要素1つの配列               | 必須               |                        |
| `columnKind`                                               | `"utf16CodeUnits"`          | 必須               |                        |
| `tool.driver.name`                                         | 空でない文字列              | 必須               |                        |
| `tool.driver.version`                                      | 文字列                      | 任意               | 空の文字列             |
| `tool.driver.rules[].id`                                   | 空でない文字列              | 必須               |                        |
| `tool.driver.rules[].name`                                 | 文字列                      | 任意               | `id`                   |
| `tool.driver.rules[].help.text`                            | 文字列                      | 任意               | 空の文字列             |
| `tool.driver.rules[].help.markdown`                        | 文字列                      | 任意               | `help.text`            |
| `invocations[0].startTimeUtc`、`endTimeUtc`                | 空でない文字列              | 必須               |                        |
| `invocations[0].executionSuccessful`                       | 真偽値                      | 必須               |                        |
| `invocations[0].toolExecutionNotifications`                | 配列                        | 任意               | 全ての観点を終えている |
| `originalUriBaseIds.BEFORE`、`AFTER`                       | 状態のフォルダ              | 差分では必須       |                        |
| `originalUriBaseIds.BEFORE`、`AFTER`の`description.text`   | 文字列                      | 任意               |                        |
| `versionControlProvenance`                                 | 要素が0か1つの配列          | 任意               | 空の配列               |
| `versionControlProvenance[0].repositoryUri`                | 絶対URI                     | 要素があれば必須   |                        |
| `versionControlProvenance[0].revisionId`                   | 空でない文字列              | 要素があれば必須   |                        |
| `versionControlProvenance[0].branch`                       | 空でない文字列              | 任意               |                        |
| `versionControlProvenance[0].mappedTo.uriBaseId`           | `AFTER`                     | 要素があれば必須   |                        |
| `artifacts[].location.uri`、`uriBaseId`                    | 文字列                      | 必須               |                        |
| `artifacts[].roles`                                        | 文字列の配列                | 任意               | 空の配列               |
| `artifacts[].contents.text`                                | 文字列                      | 指摘が指すなら必須 |                        |
| `results[].guid`、`ruleId`                                 | 空でない文字列              | 必須               |                        |
| `results[].level`                                          | `error`、`warning`、`note`  | 任意               | `warning`              |
| `results[].message.text`                                   | 文字列                      | 必須               |                        |
| `results[].message.arguments`                              | 文字列の配列                | 任意               | 空の配列               |
| `results[].locations[0].physicalLocation.artifactLocation` | `uri`、`uriBaseId`、`index` | 必須               |                        |
| `results[].locations[0].physicalLocation.region.startLine` | 1以上の整数                 | 必須               |                        |
| `properties.reviewRun.formatVersion`                       | `1`                         | 必須               |                        |
| `properties.reviewRun.baseRevision.repositoryUri`          | 絶対URI                     | 差分では必須       |                        |
| `properties.reviewRun.baseRevision.revisionId`             | 空でない文字列              | 差分では必須       |                        |
| `properties.reviewRun.baseRevision.branch`                 | 空でない文字列              | 任意               |                        |

## results.sarifの例

`src/app`をレビューし、`security/input`の観点を終えずに保存した実行の例。

````json
{
  "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
  "version": "2.1.0",
  "runs": [
    {
      "tool": {
        "driver": {
          "name": "swarm-review",
          "version": "0.1.0",
          "informationUri": "https://github.com/kkun84/swarm-review",
          "rules": [
            {
              "id": "naming",
              "name": "命名規則",
              "help": {
                "text": "命名規則",
                "markdown": "```markdown\n# 命名規則\n\n変数名は役割を表す。\n\n```"
              }
            },
            {
              "id": "security/input",
              "name": "入力検証",
              "help": {
                "text": "入力検証",
                "markdown": "```markdown\n# 入力検証\n\n外からの値を検証する。\n\n```"
              }
            }
          ]
        }
      },
      "invocations": [
        {
          "executionSuccessful": false,
          "startTimeUtc": "2026-12-11T08:13:00.000Z",
          "endTimeUtc": "2026-12-11T08:21:40.000Z",
          "toolExecutionNotifications": [
            {
              "level": "error",
              "message": { "text": "この観点のレビューを終えていません" },
              "associatedRule": { "id": "security/input", "index": 1 }
            }
          ]
        }
      ],
      "columnKind": "utf16CodeUnits",
      "artifacts": [
        {
          "location": { "uri": "src/app/main.c", "uriBaseId": "%SRCROOT%" },
          "roles": ["analysisTarget"],
          "contents": {
            "text": "int main(void) {\n  int tmp2 = 0;\n  return tmp2;\n}\n"
          }
        },
        {
          "location": { "uri": "src/app", "uriBaseId": "%SRCROOT%" },
          "roles": ["analysisTarget"]
        }
      ],
      "results": [
        {
          "guid": "0b0f6c1e-6f0a-4f6e-9a54-0d5a3c1f7e21",
          "ruleId": "naming",
          "ruleIndex": 0,
          "level": "warning",
          "message": { "text": "変数名tmp2は役割が読み取れない。" },
          "locations": [
            {
              "physicalLocation": {
                "artifactLocation": {
                  "uri": "src/app/main.c",
                  "uriBaseId": "%SRCROOT%",
                  "index": 0
                },
                "region": { "startLine": 2, "startColumn": 7, "endColumn": 11 }
              }
            }
          ]
        }
      ],
      "properties": { "reviewRun": { "formatVersion": 1 } }
    }
  ]
}
````

## 各項目

| 項目                                        | 決まり                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs`                                      | 要素は1つだけ                                                                                                                                                                                                                                                                                                                                                                |
| `tool.driver.rules[]`                       | レビュー観点1件につき1要素。`id`は観点フォルダからの相対パスから`.md`を除いたもの。`name`は観点ファイルの最初の見出し。`help.text`は観点の名前。`help.markdown`は観点ファイルの中身を、言語名`markdown`のコードブロックに入れたもの。読み手は、`help.markdown`がこの形なら中身を、そうでなければ`help.markdown`(無ければ`help.text`)を観点ファイルとして読む                 |
| `invocations[0]`                            | 開始と終了のUTC時刻。全ての観点を終えていなければ`executionSuccessful: false`                                                                                                                                                                                                                                                                                                |
| `invocations[0].toolExecutionNotifications` | 終えていない観点1件につき1要素。全て終えていれば空の配列。`level`は`error`、`associatedRule.id`はその観点の`id`。読み手は、`level`が`error`で`associatedRule`のある通知の観点だけを、終えていないと読む                                                                                                                                                                      |
| `columnKind`                                | `utf16CodeUnits`。VS Codeの`Position.character`と同じ単位                                                                                                                                                                                                                                                                                                                    |
| `artifacts[]`                               | 指摘の付いたファイルのスナップショットと、パスのレビューの対象。同じ`uriBaseId`と(デコードした)`uri`の組は1要素だけ                                                                                                                                                                                                                                                          |
| `artifacts[].roles`                         | `analysisTarget`はレビューを頼まれたもの。パスのレビューでは頼まれた対象とその中のファイル、差分のレビューでは変更したファイル(変更後)。`resultFile`は、それ以外で指摘の付いたファイル。読み手は、`analysisTarget`のうち他の`analysisTarget`の中に無いものを、パスのレビューの対象として読む。差分のレビューの変更後のファイルには、変更の種類も書く(「差分のレビュー」の節) |
| `artifacts[].contents.text`                 | 元のファイルの中身。書き手はUTF-8として読んで入れる。中身の無い要素は、レビューの対象を示すだけで、スナップショットではない                                                                                                                                                                                                                                                  |
| `results[].guid`                            | UUID。必須。将来の返信がこの値で指摘を指す。実行の中で重複してはならない(大文字と小文字は区別しない)                                                                                                                                                                                                                                                                         |
| `results[].ruleId`                          | `tool.driver.rules[]`のどれかの`id`。`ruleIndex`は読み手が使わない                                                                                                                                                                                                                                                                                                           |
| `results[].level`                           | `error`、`warning`、`note`のどれか。省略時は`warning`                                                                                                                                                                                                                                                                                                                        |
| `results[].message`                         | `text`だけを書く。読み手は`text`だけを読み、`{0}`のような置き場所を`arguments`の要素に置き換える。`markdown`は読まない                                                                                                                                                                                                                                                       |
| `results[].locations`                       | 要素は1つだけ。`artifactLocation.index`は`artifacts`の添字で、`uri`と`uriBaseId`はその要素と同じ。指す要素には`contents.text`が要る                                                                                                                                                                                                                                          |
| `region`                                    | 行と列は1始まり。`endColumn`は範囲の最後の文字の次の列。`startColumn`が無ければ行頭から、`endColumn`が無ければ終了行の末尾まで。`endLine`が無ければ`startLine`と同じ                                                                                                                                                                                                         |
| `properties.reviewRun.formatVersion`        | この形式のバージョン。1                                                                                                                                                                                                                                                                                                                                                      |

SARIFの`region`とVS Codeの`Range`の変換は、行と列からそれぞれ1を引くだけである(`src/core/position.ts`)。

文の書き方は、SARIFの決まりに従う。

- `message.text`と`help.text`は書式の無い文で、Markdownの記号やHTMLのタグを含まない(§3.11.3)。指摘の文は、レビューの担当者が書式の無い文で書く
- `help.markdown`はGitHub Flavored Markdownで、HTMLを含めない(§3.11.4)。観点ファイルにHTMLがあってもそのまま表示されるよう、観点ファイルの中身はコードブロックに入れる。コードブロックの区切りのバッククォートは、中身にある一番長いバッククォートの並びより1つ長くし、3つ以上にする
- 文の中の`{`と`}`は`{{`と`}}`と書く(§3.11.5)。読み手は戻して読む

## 差分のレビュー

`originalUriBaseIds`に`BEFORE`があれば差分のレビュー、無ければパスのレビューである。次は、`main`ブランチの`src/old.c`を`src/new name.c`に名前を変え、`src/util.c`を変更したコミットを、`main`と比べた差分の例(`tool`、`invocations`、`results`は「results.sarifの例」と同じ形なので一部を省く)。

```json
{
  "version": "2.1.0",
  "runs": [
    {
      "tool": {
        "driver": {
          "name": "swarm-review",
          "rules": [{ "id": "naming", "name": "命名規則" }]
        }
      },
      "invocations": [
        {
          "executionSuccessful": true,
          "startTimeUtc": "2026-12-11T08:13:00.000Z",
          "endTimeUtc": "2026-12-11T08:21:40.000Z"
        }
      ],
      "originalUriBaseIds": {
        "BEFORE": {
          "uri": ".review-history/20261211T081300Z-3fa9/.work/before/",
          "uriBaseId": "%SRCROOT%",
          "description": { "text": "main (a1b2c3d)" }
        },
        "AFTER": {
          "uri": ".review-history/20261211T081300Z-3fa9/.work/after/",
          "uriBaseId": "%SRCROOT%",
          "description": { "text": "feature/rename (e5f6a7b)" }
        }
      },
      "versionControlProvenance": [
        {
          "repositoryUri": "https://github.com/example/app.git",
          "revisionId": "e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4",
          "branch": "feature/rename",
          "mappedTo": { "uriBaseId": "AFTER" }
        }
      ],
      "columnKind": "utf16CodeUnits",
      "artifacts": [
        {
          "location": { "uri": "src/new%20name.c", "uriBaseId": "AFTER" },
          "roles": ["analysisTarget", "renamed"],
          "contents": { "text": "int count;\n" },
          "properties": {
            "reviewRun": {
              "previous": {
                "uri": "src/old.c",
                "uriBaseId": "BEFORE",
                "index": 2
              }
            }
          }
        },
        {
          "location": { "uri": "src/util.c", "uriBaseId": "AFTER" },
          "roles": ["analysisTarget", "modified"],
          "contents": { "text": "int b;\n" }
        },
        {
          "location": { "uri": "src/old.c", "uriBaseId": "BEFORE" },
          "contents": { "text": "int c;\n" }
        },
        {
          "location": { "uri": "src/util.c", "uriBaseId": "BEFORE" },
          "contents": { "text": "int a;\n" }
        }
      ],
      "results": [
        {
          "guid": "7a2d3c0f-2e3b-4d4c-9f50-6b7c8d9e0f1a",
          "ruleId": "naming",
          "message": { "text": "bは役割が読み取れない。" },
          "locations": [
            {
              "physicalLocation": {
                "artifactLocation": {
                  "uri": "src/util.c",
                  "uriBaseId": "AFTER",
                  "index": 1
                },
                "region": { "startLine": 1 }
              }
            }
          ]
        }
      ],
      "properties": {
        "reviewRun": {
          "formatVersion": 1,
          "baseRevision": {
            "repositoryUri": "https://github.com/example/app.git",
            "revisionId": "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0",
            "branch": "main"
          }
        }
      }
    }
  ]
}
```

- `originalUriBaseIds`の`BEFORE`と`AFTER`は、比べた2つの状態。`uri`はレビューした時のフォルダのワークスペースからの相対パスに`/`を付けたもので、`uriBaseId`は`%SRCROOT%`。ワークスペースそのものは`./`。`description.text`は人が読むための名前で(`main (a1b2c3d)`、`r1234`など)、省略できる
- 変更前(`BEFORE`)はGitのコミットかSVNのリビジョンで、そのリビジョンを`properties.reviewRun.baseRevision`に`repositoryUri`、`revisionId`、`branch`で書く。各項目の意味は`versionControlProvenance`と同じ。変更後のファイルの`roles`の`added`などは、このリビジョンの時点からの変化を表す(SARIF 2.1.0の3.24.6節の基準の時点、baseline time)
- 変更後(`AFTER`)はコミットかリビジョンか作業ツリー。コミットかリビジョンなら、`versionControlProvenance`にそのリビジョンを1要素だけ書く。`versionControlProvenance`の無い変更後は作業ツリーである
- `versionControlProvenance`は、SARIFではレビューしたファイルのリビジョンを表す(SARIF 2.1.0の3.14.13)。変更前は変更の種類を決める基準でレビューの対象ではないので、ここには書かない。`mappedTo.uriBaseId`は`AFTER`で、変更後の状態のフォルダがリポジトリの根に当たる。`repositoryUri`はリポジトリの絶対URI、`revisionId`はコミットのIDやSVNのリビジョン番号、`branch`はブランチ名
- 全ての`artifacts`の`uriBaseId`は`BEFORE`か`AFTER`である
- 変更後のファイル(`AFTER`)の`roles`に、変更の種類を1つだけ書く。`added`は追加、`modified`は変更、`renamed`は名前の変更、`unmodified`は変更していないファイル。`deleted`は書かない。コピーしたファイルは、SARIFに`copied`が無いので`added`と`previous`で表す
- `properties.reviewRun.previous`は、名前を変えたファイルとコピーしたファイルの変更前のファイルを、`uri`、`uriBaseId`、`index`で指す。`index`は`BEFORE`の`artifacts`の添字である。`modified`と、元の名前が同じ`renamed`では省き、読み手は変更前の同じパスのファイルと組にする
- 書き手は、変更後のファイルに指摘が付いた変更だけをスナップショットに入れるので、削除したファイルの変更前は入れない。読み手は、変更前のファイル(`BEFORE`)の`roles`を読まない
- 変更前の同じファイルは、コピーの元として複数のファイルの`previous`に現れてよい
- 指摘は、変更後のファイル(`AFTER`)だけを指す。変更前のファイルは、差分として並べて見せるためだけに置く
- 指摘は、変更していないファイル(`unmodified`)を指してもよい。読み手は、変更の種類のあるファイルは差分として、無いファイルは1つの文書として開く

## 読み手の検証規則

次のどれかに反する実行は開かず、履歴ビューに理由を表示する。

1. `version`が`2.1.0`で、`runs`の要素が1つ
2. `reviewRun.formatVersion`が1。2以上は「新しい形式」と表示する
3. 「必須の項目」の表の項目が揃い、型が合う
4. 全ての`results[]`に1つの`locations`があり、`guid`がUUIDで、`ruleId`が`rules`にある
5. `rules[].id`、`artifacts[]`の場所(`uriBaseId`とデコードした`uri`の組)、`results[].guid`がそれぞれ重複しない
6. `artifactLocation.index`が`artifacts`の範囲内で、`uri`と`uriBaseId`が一致し、その要素に`contents.text`がある
7. 全ての`uri`が、「ファイルの場所」の節の決まりに合う
8. `toolExecutionNotifications[].associatedRule.id`が`rules`にある
9. `region`の行と列が1以上で、開始が終了より後ろにない
10. 差分のレビューでは、「差分のレビュー」の節の決まりに合う

スナップショットの行数を超える位置は、その指摘だけを「位置がファイルの外」と添えて先頭行に表示する。LLMが書いた位置は外れることがあるので、実行全体は拒まない。

## 返信用に確保する場所

`replies/<results[].guid>/<UTC時刻>-<乱数>.json`を返信1件の置き場として予約する。今の読み手と書き手は`replies/`に触れない。
