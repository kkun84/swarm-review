# レビュー結果の保存形式

Reviewdeskのスキルは、レビューの実行1回分を、履歴ルートの直下の1つのSARIF 2.1.0のファイル(結果ファイル)に保存する。指摘があるファイルの中身(スナップショット)も、結果ファイルの`artifacts[].contents.text`に入れる。拡張機能の履歴ビューは、結果ファイルを読み取り専用で開く。

結果ファイルの形は、SARIF 2.1.0の部分集合である(Reviewdeskプロファイル)。この文書は、Reviewdeskプロファイルの決まりを定める。関わる取り決めは次の3つで、この文書が定めるのは2つ目である。

| 取り決め | 定めるもの                                                                    | 置き場                                                                          |
| -------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 契約A    | スキルのレビュー担当が書く指摘ファイル(`findings/<観点>.jsonl`)と変更の一覧   | `skills/swarm-review/SKILL.md`                                                  |
| 契約B    | 結果ファイル(Reviewdeskプロファイル)                                          | この文書                                                                        |
| 契約C    | SARIF 2.1.0そのもの。MicrosoftのSARIF Viewerやreviewdogなど、他のツールが読む | [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html) |

結果ファイルは、契約Cのツールがそのまま読める。逆に、契約Cを満たすだけのSARIFのファイルは、この文書の決まりを満たさない限りReviewdeskでは開かない。

書き出しは`src/core/review-run.ts`、読み込みは`src/core/parse-run.ts`にある。読み手は、この文書の決まりを満たすファイルだけを読む。

情報はSARIFの標準の項目に置く。標準に置き場の無いものだけを、独自の項目`properties.reviewRun`に置く。独自の項目は次の4つである。

- `properties.reviewRun.formatVersion`(SARIFのログの最上位): 結果ファイルの形の版。今の版は`2`。読み手は、自分が読める版と違う結果ファイルを開かず、書き換えもしない
- `runs[0].properties.reviewRun.baseRevision`: 差分のレビューで比べた変更前のリビジョン。SARIFの`versionControlProvenance`はレビューしたファイルのリビジョンを書く項目で、比べた先のリビジョンを書く項目が無い。形は`versionControlProvenance`の要素(versionControlDetails)から`mappedTo`を除いたもの
- `artifacts[].properties.reviewRun.previous`: 差分のレビューで、変更後のファイルと組になる変更前のファイル。SARIFの`roles`は`renamed`を表せるが、元のファイルを指す項目が無い
- `results[].properties.reviewRun.replies`: 指摘への返信と状態の変更の記録。SARIFには、指摘への返信や、誰がいつ対応したかを並べる項目が無い

指摘の修正案は、SARIFの標準の項目`results[].fixes`に書く(「修正案」)。

レビューの後に返信や状態を足す時は、同じ結果ファイルを書き換える。書き換えるのは、Reviewdeskが管理する`results[].suppressions`の要素と、`results[].properties.reviewRun.replies`だけで、それ以外の項目は変えない(「返信と状態」)。

## 結果ファイル

```text
<履歴ルート>/                               既定は .review-history(設定 reviewdesk.historyFolder)
  20261211-171300-3fa9.reviewdesk.sarif    実行ID + .reviewdesk.sarif。実行IDは現地の開始時刻(YYYYMMDD-HHMMSS) + 16進4桁の乱数
```

- 拡張子は複合拡張子`.reviewdesk.sarif`にする。末尾を`.sarif`に保って標準のSARIF 2.1.0のツールでそのまま読めるようにしつつ、どのフォルダに置かれた結果ファイルでも他のツールの`.sarif`と区別してReviewdeskのカスタムエディタで開けるようにするためである
- 実行IDは人がファイルを見分けるための名前で、レビューを始めたPCの現地の時刻で書く。同じ秒に2つ始めても、乱数で区別する
- 正確な開始時刻は、結果ファイルの中の`invocations[0].startTimeUtc`(UTC)にある。履歴の一覧はこの時刻で並べる。読めない結果ファイルは、名前の時刻で並べる
- 書き出しスクリプトは`<実行ID>.reviewdesk.sarif.<乱数>.tmp`に書いてから`<実行ID>.reviewdesk.sarif`に名前を変える。拡張機能は、返信と取り込みで結果ファイルをその場で書き換える。読み手は、履歴ルートの直下の`.reviewdesk.sarif`で終わるファイルだけを実行として扱う
- スナップショットは、指摘があるテキストファイルだけを`artifacts`に入れる。差分のレビューで、変更したファイルに指摘があれば、その変更の変更前と変更後の両方を入れる
- レビューしたファイルは、指摘が無くても全て`artifacts`に挙げる。スナップショットの無いファイルは、中身(`contents`)の無い要素にする。ビューアは、これを使って指摘の無かったファイルを見せる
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
- 観点フォルダは、`originalUriBaseIds`の`CRITERIA`に、`uri`をワークスペースからの観点フォルダの相対パスに`/`を付けたもの、`uriBaseId`を`%SRCROOT%`として書く。観点ファイルは、`CRITERIA`を基準に`<観点のid>.md`の場所にある。ビューアは、これを使ってワークスペースの今の観点ファイルを開く
- スキルは`CRITERIA`を必ず書く。`CRITERIA`の無い実行は、観点ファイルを持たない実行として読む。観点は`tool.driver.rules`から読み、指摘の表示、絞り込み、返信、書き出しはできる。観点ファイルを開くコマンドと、観点ごとに終えたかの表示は出さない

## 結果ファイルの例

`src/app`フォルダと`README.md`をレビューし、`security/input`の観点を終えずに保存した実行の例。`src/app`の中の`main.c`には指摘があり、`util.c`には指摘が無い。

````json
{
  "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
  "version": "2.1.0",
  "runs": [
    {
      "tool": {
        "driver": {
          "name": "reviewdesk",
          "fullName": "reviewdesk 0.1.0",
          "version": "0.1.0",
          "rules": [
            {
              "id": "naming",
              "shortDescription": { "text": "命名規則" },
              "fullDescription": {
                "text": "変数や関数の名前から、その役割が読み取れるかを見る。"
              },
              "helpUri": "https://example.com/review-guide/naming",
              "help": {
                "text": "変数や関数の名前から、その役割が読み取れるかを見る。",
                "markdown": "```markdown\n# 命名規則\n\n変数名は役割を表す。\n\n```"
              }
            },
            {
              "id": "security/input",
              "shortDescription": { "text": "入力検証" },
              "fullDescription": {
                "text": "外からの値を、使う前に検証しているかを見る。"
              },
              "help": {
                "text": "外からの値を、使う前に検証しているかを見る。",
                "markdown": "```markdown\n# 入力検証\n\n外からの値を検証する。\n\n```"
              }
            }
          ]
        }
      },
      "automationDetails": { "guid": "3f2504e0-4f89-41d3-9a0c-0305e82c3301" },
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
      "originalUriBaseIds": {
        "CRITERIA": { "uri": "review-criteria/", "uriBaseId": "%SRCROOT%" }
      },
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
        },
        {
          "location": { "uri": "src/app/util.c", "uriBaseId": "%SRCROOT%" },
          "roles": ["analysisTarget"]
        }
      ],
      "results": [
        {
          "guid": "0f8fad5b-d9cb-469f-a165-70867728950e",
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
          ],
          "suppressions": []
        }
      ]
    }
  ],
  "properties": { "reviewRun": { "formatVersion": 2 } }
}
````

## 各項目

| 項目                                        | 決まり                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                                   | `2.1.0`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `properties.reviewRun.formatVersion`        | 結果ファイルの形の版。今の版は`2`                                                                                                                                                                                                                                                                                                                                                                       |
| `runs`                                      | 要素は1つだけ                                                                                                                                                                                                                                                                                                                                                                                           |
| `tool.driver`                               | `name`は書いたツールの名前で、空にしない。`version`は省いてよく、書く時は`fullName`に名前とバージョンを空白でつないだものを書く(§3.19.9)。`informationUri`は省いてよく、書く時は`http`か`https`の絶対URI。スキルは`name`と`version`にスキルの名前とバージョンを書き、`informationUri`を書かない                                                                                                         |
| `tool.driver.rules[]`                       | レビュー観点1件につき1要素。指摘の`ruleId`は全てここにある。`id`は空にせず、同じ`id`を2つ書かない。`shortDescription`、`fullDescription`、`helpUri`、`help`は省いてよい。`shortDescription`が無ければ、ビューアは観点の名前に`id`を使う。`helpUri`は、書く時は`http`か`https`の絶対URI。`help.markdown`は、`originalUriBaseIds`に`CRITERIA`がある時だけ観点ファイルの本文として読む(「ファイルの場所」) |
| `automationDetails.guid`                    | 実行を特定するUUID v4(小文字の16進数、8-4-4-4-12の形)。2つの結果ファイルの返信を合わせる時に、同じ実行の結果ファイルかを確かめる                                                                                                                                                                                                                                                                        |
| `invocations`                               | 要素は1つだけ                                                                                                                                                                                                                                                                                                                                                                                           |
| `invocations[0]`                            | 開始(`startTimeUtc`)と終了(`endTimeUtc`)の時刻。SARIFの日時の形(§3.9、UTCのISO 8601で末尾が`Z`)で書き、終了を開始より前にしない。終了の時刻は、ビューアが指摘のコメントの日時に使う。全ての観点を終えていなければ`executionSuccessful: false`                                                                                                                                                           |
| `invocations[0].toolExecutionNotifications` | 終えていない観点1件につき1要素。省くか空の配列なら、終えていない観点は無い。`level`は`error`、`associatedRule`はその観点の`id`と`index`。`CRITERIA`の無い実行では書かない                                                                                                                                                                                                                               |
| `originalUriBaseIds`                        | `CRITERIA`(観点フォルダ)は観点ファイルのある実行だけが書く。差分のレビューでは`BEFORE`と`AFTER`(比べた2つの状態)も書く。「ファイルの場所」と「差分のレビュー」                                                                                                                                                                                                                                          |
| `columnKind`                                | `utf16CodeUnits`。VS Codeの`Position.character`と同じ単位                                                                                                                                                                                                                                                                                                                                               |
| `artifacts[]`                               | 指摘があるファイルのスナップショットと、レビューしたファイルと、パスのレビューの対象                                                                                                                                                                                                                                                                                                                    |
| `artifacts[].roles`                         | `analysisTarget`はレビューを頼まれたもの。パスのレビューでは頼まれた対象とレビューしたファイル、差分のレビューでは変更したファイル(削除したファイルは変更前、それ以外は変更後)。`resultFile`は、それ以外で指摘があるファイル。パスのレビューで対象に頼まれたフォルダには`directory`も付ける(§3.24.6)                                                                                                    |
| `artifacts[].contents.text`                 | 元のファイルの中身。書き手はUTF-8として読んで入れる。中身の無い要素は、指摘の無いレビューしたファイルか、パスのレビューの対象で、スナップショットではない                                                                                                                                                                                                                                               |
| `results[].guid`                            | 指摘を特定するUUID(小文字の16進数、8-4-4-4-12の形)。空にしない。返信と状態の宛先になる。1つの実行の中で重ならない                                                                                                                                                                                                                                                                                       |
| `results[].ruleId`                          | 指摘の観点の`id`。`tool.driver.rules`にある。`ruleIndex`は省いてよく、書く時はその`rules`の添字                                                                                                                                                                                                                                                                                                         |
| `results[].level`                           | `error`、`warning`、`note`のどれか。意味は「指摘の重さ」                                                                                                                                                                                                                                                                                                                                                |
| `results[].message`                         | `text`だけを書く                                                                                                                                                                                                                                                                                                                                                                                        |
| `results[].locations`                       | 要素は1つだけ。`artifactLocation`の`index`は`artifacts`の添字で、指す要素には`contents.text`がある。`uri`と`uriBaseId`は、`index`の指す要素の`location`と同じ                                                                                                                                                                                                                                           |
| `results[].suppressions`                    | Reviewdeskが管理する要素は、`kind`が`external`で`status`が`accepted`のもの。予定なしとしてクローズした指摘は、この要素を1つ持つ(`justification`は理由)。それ以外の指摘は、この要素を持たない。他のツールが書いた、それ以外の要素は読み飛ばし、書き換える時も残す。返信の無い指摘では、省くか空の配列でもよい。書き手は、Reviewdeskの要素が無ければ空の配列を書く                                        |
| `results[].fixes`                           | 修正案がある時だけ書く。「修正案」                                                                                                                                                                                                                                                                                                                                                                      |
| `results[].properties.reviewRun.replies`    | 返信がある時だけ書く。「返信と状態」                                                                                                                                                                                                                                                                                                                                                                    |
| `region`                                    | 行と列は1始まり。`endColumn`は範囲の最後の文字の次の列。`startColumn`が無ければ行頭から、`endColumn`が無ければ終了行の末尾まで。`endLine`が無ければ`startLine`と同じ。範囲は、指すスナップショットの行数と、各行のUTF-16のコード単位の数の中にある                                                                                                                                                      |

パスのレビューの対象は、`analysisTarget`の要素のうち、他の`analysisTarget`の要素の中に無いものである。対象のファイルに指摘があれば、そのスナップショットの要素が対象も兼ねる。

パスのレビューでレビューしたファイルは、`analysisTarget`の要素のうち`directory`の無いものである。書き手は、対象のファイルと、対象のフォルダの中の全てのファイルを挙げる。ただし、履歴フォルダの中と、`.git`、`.svn`、`.hg`、`node_modules`のフォルダの中は挙げない。挙げたファイルに指摘があれば、そのスナップショットの要素がレビューしたファイルも兼ねる。

SARIFの`region`とVS Codeの`Range`の変換は、行と列からそれぞれ1を引くだけである(`src/core/position.ts`)。

文の書き方は、SARIFの決まりに従う。

- `message.text`、`shortDescription.text`、`fullDescription.text`、`help.text`は書式の無い文で、Markdownの記号やHTMLのタグを含まない(§3.11.3)。指摘の文は、レビューの担当者が書式の無い文で書く
- `help.markdown`はGitHub Flavored Markdownで、HTMLを含めない(§3.11.4)。観点ファイルにHTMLがあってもそのまま表示されるよう、観点ファイルの中身はコードブロックに入れる。コードブロックの区切りのバッククォートは、中身にある一番長いバッククォートの並びより1つ長くし、3つ以上にする
- 文の中の`{`と`}`は`{{`と`}}`と書く(§3.11.5)。読み手は`{0}`のような置き場所を`arguments`の要素に置き換え、`{{`と`}}`を戻して読む

## 指摘の重さ

`level`はSARIFの3つの値をそのまま使う。独自の値を足すと、他のSARIFのビューアで読めなくなるためである。

| `level`   | 意味                     | 対応     |
| --------- | ------------------------ | -------- |
| `error`   | 重大な問題               | 求める   |
| `warning` | 問題                     | 求める   |
| `note`    | 小さな問題か、改善の機会 | 求めない |

「問題かどうかを人に判断してほしい」という分類(SARIFの`kind: review`)は使わない。確信を持てない点も、レビューの担当者が`warning`か`note`に決める。

## 修正案

レビューの担当者は、指摘に修正案を1つ付けられる。修正案は、指摘の行を丸ごと置き換える行の並びで、SARIFの`fixes`(§3.55)に書く。MicrosoftのSARIF Viewerは修正案をクイックフィックスとして当て、reviewdogはGitHubのプルリクエストのレビューコメントで提案(suggestion)にする。

```json
{
  "guid": "0f8fad5b-d9cb-469f-a165-70867728950e",
  "ruleId": "naming",
  "ruleIndex": 0,
  "level": "warning",
  "message": { "text": "変数名tmp2は役割が読み取れない。" },
  "locations": [
    {
      "physicalLocation": {
        "artifactLocation": { "uri": "src/app/main.c", "uriBaseId": "%SRCROOT%", "index": 0 },
        "region": { "startLine": 2, "endLine": 3 }
      }
    }
  ],
  "fixes": [
    {
      "description": { "text": "役割の分かる名前countにする" },
      "artifactChanges": [
        {
          "artifactLocation": { "uri": "src/app/main.c", "uriBaseId": "%SRCROOT%", "index": 0 },
          "replacements": [
            {
              "deletedRegion": { "startLine": 2, "endLine": 3 },
              "insertedContent": { "text": "  int count = 0;\n  return count;" }
            }
          ]
        }
      ]
    }
  ],
  "suppressions": []
}
```

| 項目                                   | 決まり                                                                                                                       |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `description.text`                     | 修正案の説明。書式の無い文で、`{`と`}`は`{{`と`}}`と書く                                                                     |
| `artifactChanges`                      | 要素は1つだけ。`artifactLocation`は指摘の`artifactLocation`と同じ。修正案は指摘があるファイルだけを変える                    |
| `replacements`                         | 要素は1つだけ。指摘の行(`region`の開始行から終了行まで。終了列が1で終了行が開始行より後なら、終了行の前の行まで)を置き換える |
| `replacements[0].deletedRegion`        | 行を置き換える時は、指摘の行の`startLine`と`endLine`だけを書き、列を書かない。終了行の改行は残る(§3.30.2)                    |
| `replacements[0].insertedContent.text` | 置き換え後の行を、スナップショットの最初の改行(無ければLF)でつないだもの。最後の行の後には改行を付けない                     |

行を消す修正案(置き換え後の行が無いもの)は、行の改行も消すため、`deletedRegion`に列を書く。`insertedContent.text`は空にする。

- 指摘の行の後に行があれば、指摘の開始行の1列目から、終了行の次の行の1列目までを消す(`{ "startLine": 2, "startColumn": 1, "endLine": 4, "endColumn": 1 }`)
- 指摘の行がファイルの最後で、前に行があれば、前の行の末尾から終了行の末尾までを消す
- ファイルの全ての行を消す時は、行だけの範囲を消す

読み手は、`deletedRegion`と`insertedContent.text`から置き換え後の行を読み、同じ行を書き手の規則で書き直して一致するかを確かめる。SARIFとして正しくても、この節の形に合わない修正案(書き手の規則で書き直せないもの、指摘があるファイル以外を変えるもの、説明の無いもの、2つ以上の修正案)は、修正案の無い指摘として読み、指摘は表示する。返信を足す時も、その`fixes`は消さずにそのまま残す。`fixes`が配列でない、`artifactLocation`の無い変更など、SARIFとして読めない修正案のある実行は開かない(「開けない実行」)。

他のビューアでの扱いには、次の制約がある(2026-12-14に各ツールのソースで確認)。

- MicrosoftのSARIF Viewerは、範囲の開始を行の最初の空白でない文字まで進めるため、字下げのある行の置き換えでは、元の字下げの後ろに置き換え後の行が入る
- reviewdogは、列の付いた`deletedRegion`の行をバイト数で切るため、ファイルの最後の行を消す修正案で、前の行か消す行にASCII以外の文字があると、提案の行が崩れる。行を消す修正案で、消す範囲の次の行が差分の中に無ければ、提案にできず、コメントに提案の誤り(reviewdog suggestion error)を折りたたんで添える

## 返信と状態

指摘の状態は、オープン(`open`)、クローズ(完了)(`completed`)、クローズ(予定なし)(`not_planned`)の3つである。名前と値は、GitHubのissueの状態とクローズの理由(`state_reason`)に合わせる。返信が無ければオープンで、状態を変えた返信があれば、返信を(`timeUtc`, `id`)の順に並べた時に最後になる、状態を変えた返信の状態になる。要対応の指摘として数えるのは、`error`と`warning`のうち状態がオープンの指摘である。

返信は、予定なしとしてクローズした理由と、誰がどう対応したかを残すために書く。宛先、通知、未読は無い。

```json
{
  "guid": "0f8fad5b-d9cb-469f-a165-70867728950e",
  "ruleId": "naming",
  "ruleIndex": 0,
  "level": "warning",
  "message": { "text": "変数名tmp2は役割が読み取れない。" },
  "locations": [
    {
      "physicalLocation": {
        "artifactLocation": { "uri": "src/app/main.c", "uriBaseId": "%SRCROOT%", "index": 0 },
        "region": { "startLine": 2, "startColumn": 7, "endColumn": 11 }
      }
    }
  ],
  "suppressions": [
    {
      "kind": "external",
      "status": "accepted",
      "justification": "外部の仕様書の名前に合わせている。"
    }
  ],
  "properties": {
    "reviewRun": {
      "replies": [
        {
          "id": "9b2d6c1e-3f4a-4b5c-8d6e-7f8091a2b3c4",
          "timeUtc": "2026-12-12T01:00:00.000Z",
          "author": { "name": "GitHub Copilot", "kind": "agent" },
          "message": { "text": "変数名をcountに変えた。" },
          "state": "completed"
        },
        {
          "id": "1c3e5a7b-9d2f-4e6a-b8c0-d2e4f6a8b0c2",
          "timeUtc": "2026-12-12T02:30:00.000Z",
          "author": { "name": "suzuki", "kind": "person" },
          "message": { "text": "外部の仕様書の名前に合わせている。" },
          "state": "not_planned"
        }
      ]
    }
  }
}
```

| 項目           | 決まり                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`           | 返信を特定するUUID v4(小文字の16進数、8-4-4-4-12の形)。1つの指摘の中で重ならない。2つの結果ファイルの返信を合わせる時に、同じ返信かを確かめる |
| `timeUtc`      | 返信を書いた時刻。SARIFの日時の形(§3.9)                                                                                                       |
| `author.name`  | 書いた人の名前。人ならOSのユーザー名、エージェントならエージェントの名前。空白だけにしない                                                    |
| `author.kind`  | 人なら`person`、エージェントなら`agent`                                                                                                       |
| `message.text` | 返信の文。書式の無い文で、`{`と`}`はそのまま書く。状態を変えない返信と、`not_planned`にする返信では空白だけにもしない                         |
| `state`        | 状態を変える時だけ書く。`open`、`completed`、`not_planned`のどれか。エージェントの返信は`not_planned`にしない                                 |

- 書き手は、返信を(`timeUtc`, `id`)の順に並べて書く。時刻は`Date.parse`で比べ、同じ時刻なら`id`の文字列で比べる。読み手は、並びが違っていても、この順に並べ直して読む
- 返信を新しく足す時は、前の返信を書き換えない。新しい返信の`id`は乱数で作るUUID v4で、`timeUtc`は今の時刻である。今の時刻がその指摘の最後の返信の時刻より前なら、足さずに理由を返す
- 予定なしとしてクローズすると決めるのは人だけである。エージェント(`author.kind`が`agent`)の返信で`not_planned`にしない
- 返信を新しく足す時は、今の状態から移れる状態にだけ変える。オープンからは`completed`か`not_planned`に、クローズからは`open`に変えられる。状態を変えない返信は、どの状態の指摘にも足せる。結果ファイルを読む時と、2つの結果ファイルの返信を合わせる時は、この移り方を確かめない。別々に足した返信を合わせると、`completed`にする返信が2つ続くことがある
- 予定なしとしてクローズしたことは`suppressions`でも表す。状態が`not_planned`の指摘は、最後に`not_planned`とした返信の文を理由(`justification`)にした、Reviewdeskが管理する要素(`kind`が`external`、`status`が`accepted`)を1つ持つ。それ以外の指摘は、この要素を持たない。返信を書き換える時は、この要素だけを作り直し、他のツールが書いた要素は残す。MicrosoftのSARIF Viewerは`suppressions`のある指摘を既定で隠し、reviewdogは投稿しない
- `status`の`underReview`は使わない。ツールによって、抑制されていないと読むものと抑制済みと読むものがある
- 実行をまたいだ指摘の突き合わせ(`baselineState`、`fingerprints`)はしない。AIの指摘は毎回文が変わり、同じ指摘かを確かめられない
- 返信を書き換える時は、結果ファイルの知らない項目を残す。返信の要素にこの文書に無い項目があれば、その返信が残る限りその項目も残す

2つの結果ファイルの返信を合わせる(取り込む)時は、次のように決める。

- 合わせるのは、`automationDetails.guid`が同じで、返信と`suppressions`のほかの中身(指摘、位置、文、スナップショットなど)が同じ結果ファイルだけである。違えば、合わせずに理由を返す
- `id`が違う返信は、両方を残す。`id`も中身も同じ返信は1つにする。`id`が同じで中身の違う返信があれば、合わせずに理由を返す
- 合わせた返信は(`timeUtc`, `id`)の順に並べる。合わせ方は、合わせる順によらず同じ結果になり(可換、結合的)、同じ結果ファイルを2度合わせても変わらない(冪等)
- 合わせた後の状態は、並べた返信から決め直す。移り方は確かめない

拡張機能と書き出しスクリプトは、1つの結果ファイルへの書き込みを、同じプロセスの中で1つずつ順に行う。書く直前に結果ファイルを読み直し、その結果ファイルに今の返信を合わせてから書く。

## 差分のレビュー

`originalUriBaseIds`に`BEFORE`があれば差分のレビュー、無ければパスのレビューである。次は、`main`ブランチの`src/old.c`を`src/new name.c`に名前を変え、`src/util.c`を変更したコミットを、`main`と比べた差分の例(`tool`と`invocations`は「結果ファイルの例」と同じ形なので一部を省く)。

````json
{
  "version": "2.1.0",
  "runs": [
    {
      "tool": {
        "driver": {
          "name": "reviewdesk",
          "fullName": "reviewdesk 0.1.0",
          "version": "0.1.0",
          "rules": [
            {
              "id": "naming",
              "shortDescription": { "text": "命名規則" },
              "fullDescription": {
                "text": "変数や関数の名前から、その役割が読み取れるかを見る。"
              },
              "help": {
                "text": "変数や関数の名前から、その役割が読み取れるかを見る。",
                "markdown": "```markdown\n# 命名規則\n\n変数名は役割を表す。\n\n```"
              }
            }
          ]
        }
      },
      "automationDetails": { "guid": "6fa459ea-ee8a-4ca4-894e-db77e160355e" },
      "invocations": [
        {
          "executionSuccessful": true,
          "startTimeUtc": "2026-12-11T08:13:00.000Z",
          "endTimeUtc": "2026-12-11T08:21:40.000Z",
          "toolExecutionNotifications": []
        }
      ],
      "originalUriBaseIds": {
        "CRITERIA": { "uri": "review-criteria/", "uriBaseId": "%SRCROOT%" },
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
          "contents": { "text": "int b;\n" },
          "properties": {
            "reviewRun": {
              "previous": {
                "uri": "src/util.c",
                "uriBaseId": "BEFORE",
                "index": 3
              }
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
        },
        {
          "location": { "uri": "src/added.c", "uriBaseId": "AFTER" },
          "roles": ["analysisTarget", "added"]
        },
        {
          "location": { "uri": "src/gone.c", "uriBaseId": "BEFORE" },
          "roles": ["analysisTarget", "deleted"]
        }
      ],
      "results": [
        {
          "guid": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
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
          ],
          "suppressions": []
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
  ],
  "properties": { "reviewRun": { "formatVersion": 2 } }
}
````

- `originalUriBaseIds`の`BEFORE`と`AFTER`は、比べた2つの状態。`CRITERIA`はパスのレビューと同じく観点フォルダ。`description.text`は人が読むための名前で(`main (a1b2c3d)`、`r1234`など)、省略できる
- コミットかリビジョンの状態は、レビューの間だけ一時フォルダに取り出すので、`uri`と`uriBaseId`を書かない(§3.4.3は、`originalUriBaseIds`の要素の`uri`を省くことを認める)。作業ツリーの状態だけ、`uri`にそのフォルダのワークスペースからの相対パスに`/`を付けたものを、`uriBaseId`に`%SRCROOT%`を書く。ワークスペースそのものは`./`
- 変更前(`BEFORE`)はGitのコミットかSVNのリビジョンで、そのリビジョンを`properties.reviewRun.baseRevision`に`repositoryUri`、`revisionId`、`branch`で書く。各項目の意味は`versionControlProvenance`と同じ。変更後のファイルの`roles`の`added`などは、このリビジョンの時点からの変化を表す(§3.24.6の基準の時点、baseline time)
- 変更後(`AFTER`)はコミットかリビジョンか作業ツリー。コミットかリビジョンなら、`versionControlProvenance`にそのリビジョンを1要素だけ書き、`AFTER`に`uri`を書かない。作業ツリーなら、`versionControlProvenance`を書かず、`AFTER`の`uri`にそのフォルダを書く
- `versionControlProvenance`は、SARIFではレビューしたファイルのリビジョンを表す(§3.14.13)。変更前は変更の種類を決める基準でレビューの対象ではないので、ここには書かない。`mappedTo.uriBaseId`は`AFTER`で、変更後の状態のフォルダがリポジトリのルートに当たる。`repositoryUri`はリポジトリの絶対URI、`revisionId`はコミットのIDやSVNのリビジョン番号、`branch`はブランチ名
- 全ての`artifacts`の`uriBaseId`は`BEFORE`か`AFTER`である
- 変更後のファイル(`AFTER`)の`roles`に、変更の種類を1つだけ書く。`added`は追加、`modified`は変更、`renamed`は名前の変更、`unmodified`は変更していないファイル。コピーしたファイルは、SARIFに`copied`が無いので`added`と`previous`で表す。変更前のファイル(`BEFORE`)には、削除したファイルの`analysisTarget`と`deleted`のほかは`roles`を書かない
- `properties.reviewRun.previous`は、変更前のファイルのある変更(`modified`、`renamed`、コピー)の全てで、変更前のファイルを`uri`と`uriBaseId`で指す。変更前のファイルのスナップショットがある時は、`index`でその`artifacts`の添字も指す。変更前の同じファイルは、コピーの元として複数の`previous`に現れてよい
- 書き手は、変更後のファイルに指摘が付いた変更だけをスナップショットに入れる。削除したファイルは入れない
- 変更の一覧(`changes.json`の`changes[]`)の全てを、レビューしたファイルとして`analysisTarget`の要素に書く。スナップショットのある変更はその変更後の要素が兼ね、スナップショットの無い変更は中身の無い要素にする。削除したファイルは、変更前(`BEFORE`)の中身の無い要素に`analysisTarget`と`deleted`を付けて書く
- 指摘は、変更後のファイル(`AFTER`)だけを指す。変更していないファイル(`unmodified`)を指すこともある。変更前のファイルは、差分として並べて見せるためだけに置く。読み手は、変更の種類のあるファイルは差分として、無いファイルは1つの文書として開く

## 開けない実行

読み手は、次のどれかに当たる実行を開かず、履歴ビューに理由を表示する。返信を足す時と取り込む時も、書き換えずに理由を返す。

- UTF-8として読めないバイト列がある
- `version`が`2.1.0`でないか、`properties.reviewRun.formatVersion`が無いか、読める版と違う
- この文書で書くと決めた項目が欠けているか、型が違う。`runs`、`invocations`、指摘の`locations`の要素が1つでない
- `columnKind`が`utf16CodeUnits`でない
- `automationDetails.guid`、指摘の`guid`、返信の`id`の形が違うか、重なる
- 観点の`id`が空か重なる。指摘の`ruleId`が`tool.driver.rules`に無いか、`ruleIndex`が別の観点を指す
- `informationUri`か`helpUri`が`http`か`https`の絶対URIでない
- 終了の時刻が開始の時刻より前
- `CRITERIA`の無い実行に、終えていない観点の知らせがある
- `help.markdown`が、書き手の規則で観点ファイルの本文を入れたコードブロックになっていない(`CRITERIA`のある実行だけ)
- Reviewdeskが管理する`suppressions`の要素が返信の状態と合わない
- 書いた人の名前か文が空白だけの返信や、エージェントが`not_planned`にした返信がある
- `index`が`artifacts`の範囲の外か、中身の無い要素を指すか、`uri`と`uriBaseId`が`index`の指す要素と違う
- 指摘の`region`が、指すスナップショットの範囲の外にある
- `artifacts[].location.uri`、作業ツリーの状態、観点フォルダの`uri`、観点ID(`rules[].id`)のどれかが、基準のフォルダの外を指す(`../`を含むパス、絶対パス、`\`を含むパス)

理由は`runs[0].results[0].ruleId: tool.driver.rulesにありません(other)`のように、誤りの場所をJSONのパスで示す。誤りが2つ以上ある時は、1行に1つずつ挙げることがある。
