# レビュー結果の保存形式

Swarm Reviewのスキルは、レビューの実行1回分を、履歴ルートの直下の1つのSARIF 2.1.0のファイル(結果ファイル)に保存する。指摘の付いたファイルの中身(スナップショット)も、結果ファイルの`artifacts[].contents.text`に入れる。拡張機能の履歴ビューは、結果ファイルを読み取り専用で開く。

書き出しは`src/core/review-run.ts`、読み込みは`src/core/parse-run.ts`にある。読み手は、書き手が書く形だけを読む。

情報はSARIFの標準の項目に置く。標準に置き場の無いものだけを、独自の項目`properties.reviewRun`に置く。独自の項目は次の2つである。

- `runs[0].properties.reviewRun.baseRevision`: 差分のレビューで比べた変更前のリビジョン。SARIFの`versionControlProvenance`はレビューしたファイルのリビジョンを書く項目で、比べた先のリビジョンを書く項目が無い。形は`versionControlProvenance`の要素(versionControlDetails)から`mappedTo`を除いたもの
- `artifacts[].properties.reviewRun.previous`: 差分のレビューで、変更後のファイルと組になる変更前のファイル。SARIFの`roles`は`renamed`を表せるが、元のファイルを指す項目が無い

## 結果ファイル

```text
<履歴ルート>/                       既定は .review-history(設定 swarmReview.historyFolder)
  20261211T081300Z-3fa9.sarif       実行ID + .sarif。実行IDはUTCの開始時刻 + 16進4桁の乱数
```

- 実行IDは名前の順が時刻の順になる。同じ秒に2つ始めても、乱数で区別する
- 書き手は`<実行ID>.sarif.tmp`に書いてから`<実行ID>.sarif`に名前を変える。読み手は、履歴ルートの直下の`.sarif`で終わるファイルだけを実行として扱う
- スナップショットは、指摘の付いたテキストファイルだけを`artifacts`に入れる。差分のレビューで、変更したファイルに指摘があれば、その変更の変更前と変更後の両方を入れる
- 履歴ルートはバージョン管理に入れない(SVNは`svn:ignore`、gitは`.gitignore`)。人に渡す時は、結果ファイルを渡す

## ファイルの場所

ファイルとフォルダは`artifactLocation`の`uri`と`uriBaseId`の組で指す(SARIF 2.1.0 §3.4)。

| レビュー       | `uriBaseId`                       | `uri`                                |
| -------------- | --------------------------------- | ------------------------------------ |
| パスのレビュー | `%SRCROOT%`(ワークスペース)       | ワークスペースからの相対パス         |
| 差分のレビュー | `BEFORE`(変更前)か`AFTER`(変更後) | その側の状態のフォルダからの相対パス |

- `uri`は相対参照で、区切りは`/`。区切りの間の各部分をパーセントエンコードする(`a b.c`は`a%20b.c`、`日本語`は`%E6%97%A5%E6%9C%AC%E8%AA%9E`)
- ワークスペースそのものは`./`と書く
- `%SRCROOT%`は`originalUriBaseIds`に宣言しない。読み手がワークスペースのフォルダとして解決する

## 結果ファイルの例

`src/app`フォルダと`README.md`をレビューし、`security/input`の観点を終えずに保存した実行の例。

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
          "location": { "uri": "README.md", "uriBaseId": "%SRCROOT%" },
          "roles": ["analysisTarget"]
        },
        {
          "location": { "uri": "src/app", "uriBaseId": "%SRCROOT%" },
          "roles": ["analysisTarget", "directory"]
        }
      ],
      "results": [
        {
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
      ]
    }
  ]
}
````

## 各項目

| 項目                                        | 決まり                                                                                                                                                                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs`                                      | 要素は1つだけ                                                                                                                                                                                                                                                  |
| `tool.driver`                               | `name`と`version`はスキルの名前とバージョン。`informationUri`はリポジトリのURL                                                                                                                                                                                 |
| `tool.driver.rules[]`                       | レビュー観点1件につき1要素。`id`は観点フォルダからの相対パスから`.md`を除いたもの。`name`は観点ファイルの最初の見出し。`help.text`は観点の名前。`help.markdown`は観点ファイルの中身を、言語名`markdown`のコードブロックに入れたもの                            |
| `invocations[0]`                            | 開始と終了のUTC時刻。全ての観点を終えていなければ`executionSuccessful: false`                                                                                                                                                                                  |
| `invocations[0].toolExecutionNotifications` | 終えていない観点1件につき1要素。全て終えていれば空の配列。`level`は`error`、`associatedRule`はその観点の`id`と`index`                                                                                                                                          |
| `columnKind`                                | `utf16CodeUnits`。VS Codeの`Position.character`と同じ単位                                                                                                                                                                                                      |
| `artifacts[]`                               | 指摘の付いたファイルのスナップショットと、パスのレビューの対象                                                                                                                                                                                                 |
| `artifacts[].roles`                         | `analysisTarget`はレビューを頼まれたもの。パスのレビューでは頼まれた対象とその中のファイル、差分のレビューでは変更したファイル(変更後)。`resultFile`は、それ以外で指摘の付いたファイル。パスのレビューで対象に頼まれたフォルダには`directory`も付ける(§3.24.6) |
| `artifacts[].contents.text`                 | 元のファイルの中身。書き手はUTF-8として読んで入れる。中身の無い要素はパスのレビューの対象で、スナップショットではない                                                                                                                                          |
| `results[].ruleId`                          | 指摘の観点の`id`。`ruleIndex`はその`rules`の添字                                                                                                                                                                                                               |
| `results[].level`                           | `error`、`warning`、`note`のどれか                                                                                                                                                                                                                             |
| `results[].message`                         | `text`だけを書く                                                                                                                                                                                                                                               |
| `results[].locations`                       | 要素は1つだけ。`artifactLocation.index`は`artifacts`の添字で、指す要素には`contents.text`がある                                                                                                                                                                |
| `region`                                    | 行と列は1始まり。`endColumn`は範囲の最後の文字の次の列。`startColumn`が無ければ行頭から、`endColumn`が無ければ終了行の末尾まで。`endLine`が無ければ`startLine`と同じ                                                                                           |

パスのレビューの対象は、`analysisTarget`の要素のうち、他の`analysisTarget`の要素の中に無いものである。対象のファイルに指摘があれば、そのスナップショットの要素が対象も兼ねる。

SARIFの`region`とVS Codeの`Range`の変換は、行と列からそれぞれ1を引くだけである(`src/core/position.ts`)。

文の書き方は、SARIFの決まりに従う。

- `message.text`と`help.text`は書式の無い文で、Markdownの記号やHTMLのタグを含まない(§3.11.3)。指摘の文は、レビューの担当者が書式の無い文で書く
- `help.markdown`はGitHub Flavored Markdownで、HTMLを含めない(§3.11.4)。観点ファイルにHTMLがあってもそのまま表示されるよう、観点ファイルの中身はコードブロックに入れる。コードブロックの区切りのバッククォートは、中身にある一番長いバッククォートの並びより1つ長くし、3つ以上にする
- 文の中の`{`と`}`は`{{`と`}}`と書く(§3.11.5)。読み手は`{0}`のような置き場所を`arguments`の要素に置き換え、`{{`と`}}`を戻して読む

## 差分のレビュー

`originalUriBaseIds`に`BEFORE`があれば差分のレビュー、無ければパスのレビューである。次は、`main`ブランチの`src/old.c`を`src/new name.c`に名前を変え、`src/util.c`を変更したコミットを、`main`と比べた差分の例(`tool`と`invocations`は「結果ファイルの例」と同じ形なので一部を省く)。

```json
{
  "version": "2.1.0",
  "runs": [
    {
      "tool": {
        "driver": {
          "name": "swarm-review",
          "version": "0.1.0",
          "rules": [{ "id": "naming", "name": "命名規則" }]
        }
      },
      "invocations": [
        {
          "executionSuccessful": true,
          "startTimeUtc": "2026-12-11T08:13:00.000Z",
          "endTimeUtc": "2026-12-11T08:21:40.000Z",
          "toolExecutionNotifications": []
        }
      ],
      "originalUriBaseIds": {
        "BEFORE": {
          "description": { "text": "main (a1b2c3d)" }
        },
        "AFTER": {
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
              "previous": { "uri": "src/old.c", "uriBaseId": "BEFORE", "index": 2 }
            }
          }
        },
        {
          "location": { "uri": "src/util.c", "uriBaseId": "AFTER" },
          "roles": ["analysisTarget", "modified"],
          "contents": { "text": "int b;\n" },
          "properties": {
            "reviewRun": {
              "previous": { "uri": "src/util.c", "uriBaseId": "BEFORE", "index": 3 }
            }
          }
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
          "ruleId": "naming",
          "ruleIndex": 0,
          "level": "warning",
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

- `originalUriBaseIds`の`BEFORE`と`AFTER`は、比べた2つの状態。`description.text`は人が読むための名前で(`main (a1b2c3d)`、`r1234`など)、省略できる
- コミットかリビジョンの状態は、レビューの間だけ一時フォルダに取り出すので、`uri`と`uriBaseId`を書かない(§3.4.3は、`originalUriBaseIds`の要素の`uri`を省くことを認める)。作業ツリーの状態だけ、`uri`にそのフォルダのワークスペースからの相対パスに`/`を付けたものを、`uriBaseId`に`%SRCROOT%`を書く。ワークスペースそのものは`./`
- 変更前(`BEFORE`)はGitのコミットかSVNのリビジョンで、そのリビジョンを`properties.reviewRun.baseRevision`に`repositoryUri`、`revisionId`、`branch`で書く。各項目の意味は`versionControlProvenance`と同じ。変更後のファイルの`roles`の`added`などは、このリビジョンの時点からの変化を表す(§3.24.6の基準の時点、baseline time)
- 変更後(`AFTER`)はコミットかリビジョンか作業ツリー。コミットかリビジョンなら、`versionControlProvenance`にそのリビジョンを1要素だけ書き、`AFTER`に`uri`を書かない。作業ツリーなら、`versionControlProvenance`を書かず、`AFTER`の`uri`にそのフォルダを書く
- `versionControlProvenance`は、SARIFではレビューしたファイルのリビジョンを表す(§3.14.13)。変更前は変更の種類を決める基準でレビューの対象ではないので、ここには書かない。`mappedTo.uriBaseId`は`AFTER`で、変更後の状態のフォルダがリポジトリの根に当たる。`repositoryUri`はリポジトリの絶対URI、`revisionId`はコミットのIDやSVNのリビジョン番号、`branch`はブランチ名
- 全ての`artifacts`の`uriBaseId`は`BEFORE`か`AFTER`である
- 変更後のファイル(`AFTER`)の`roles`に、変更の種類を1つだけ書く。`added`は追加、`modified`は変更、`renamed`は名前の変更、`unmodified`は変更していないファイル。コピーしたファイルは、SARIFに`copied`が無いので`added`と`previous`で表す。変更前のファイル(`BEFORE`)には`roles`を書かない
- `properties.reviewRun.previous`は、変更前のファイルのある変更(`modified`、`renamed`、コピー)の全てで、変更前のファイルを`uri`、`uriBaseId`、`index`で指す。`index`は`artifacts`の添字である。変更前の同じファイルは、コピーの元として複数の`previous`に現れてよい
- 書き手は、変更後のファイルに指摘が付いた変更だけをスナップショットに入れる。削除したファイルは入れない
- 指摘は、変更後のファイル(`AFTER`)だけを指す。変更していないファイル(`unmodified`)を指すこともある。変更前のファイルは、差分として並べて見せるためだけに置く。読み手は、変更の種類のあるファイルは差分として、無いファイルは1つの文書として開く

## 開けない実行

読み手は、書き手が書く項目が欠けているか型が違う実行と、`index`が`artifacts`の範囲の外か中身の無い要素を指す実行を開かず、履歴ビューに理由を表示する。理由は`runs[0].results[0].ruleId: tool.driver.rulesにありません(other)`のように、誤りの場所をJSONのパスで示す。

スナップショットの行数を超える位置は、その指摘だけを「位置がファイルの外」と添えて先頭行に表示する。LLMが書いた位置は外れることがあるので、実行全体は拒まない。
