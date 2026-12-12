# C言語のセンサー制御(c-sensor)

8ビットのマイコンで動くセンサー制御のC言語のコードを、4つの観点でレビューするサンプルです。ファイルの一部をShift_JISにしてあるので、文字コードを尋ねる流れと、UTF-8でないファイルへの指摘の表示を試せます。

## 中身

```text
c-sensor/
  review-criteria/
    memory-safety.md     メモリの安全性
    integer.md           整数の扱い
    interrupt.md         割り込みと共有する変数
    comment.md           コメントと実装の食い違い
  src/
    sensor.c             Shift_JIS。メモリの安全性と、コメントとの食い違い
    filter.c             Shift_JIS。整数の扱い
    isr.c                UTF-8。割り込みと共有する変数
    sensor.h             ASCIIだけ。問題は無い
    clamp.c              ASCIIだけ。問題は無い
    calibration.bin      バイナリ。レビューの対象から外れる
```

## 試し方

`examples/c-sensor`フォルダをワークスペースとして開き、`/swarm-review src`を送ります。

1. スキルの`begin`が、UTF-8でないファイル(`sensor.c`と`filter.c`)があると言って失敗します
2. エージェントが文字コードを尋ねるので、Shift_JISと答えます
3. エージェントが`--encoding shift_jis`を付けて`begin`をやり直します
4. `begin`の出力の`skipped[]`に、`src/calibration.bin`が`binary`として入ります

`--encoding`はUTF-8でないファイルだけに使われるので、UTF-8の`isr.c`とASCIIのファイルはそのまま読まれます。結果の`results.sarif`では、`sensor.c`と`filter.c`の`artifacts[].encoding`が`shift_jis`になり、履歴ビューでも日本語のコメントが文字化けせずに表示されます。

## 出るはずの指摘

| 観点            | ファイル       | 行     | 内容                                                                                  |
| --------------- | -------------- | ------ | ------------------------------------------------------------------------------------- |
| `memory-safety` | `src/sensor.c` | 8      | `strcpy`で、16バイトの`name`に長さを確かめずに書いている                              |
| `memory-safety` | `src/sensor.c` | 14     | `count`が32以上になると`history`の外に書く                                            |
| `memory-safety` | `src/sensor.c` | 21     | `sprintf`で、大きさのわからない`buf`に書いている                                      |
| `memory-safety` | `src/sensor.c` | 27     | `count`が0の時、添字が-1になる                                                        |
| `comment`       | `src/sensor.c` | 5〜8   | 長い名前を切り詰めると書いてあるが、切り詰めていない                                  |
| `comment`       | `src/sensor.c` | 11〜15 | 古いものから上書きすると書いてあるが、上書きしていない                                |
| `comment`       | `src/sensor.c` | 24〜27 | 測定値が無い時は0を返すと書いてあるが、0を返していない                                |
| `integer`       | `src/filter.c` | 6〜8   | `int16_t`の`sum`に足し続けるとあふれる                                                |
| `integer`       | `src/filter.c` | 10     | `n`が0の時に0で割る                                                                   |
| `integer`       | `src/filter.c` | 16     | 差が負の時、`uint32_t`の`threshold`と比べると大きな正の値になり、上がったと判定される |
| `integer`       | `src/filter.c` | 22     | `ms`が8192以上の時、`ms * 8`が`uint16_t`の戻り値に収まらない                          |
| `interrupt`     | `src/isr.c`    | 3〜4   | `data_ready`と`latest_raw`に`volatile`が無く、16行の待ち合わせが無限ループになりうる  |
| `interrupt`     | `src/isr.c`    | 19     | 16ビットの`latest_raw`を、割り込みを止めずに読んでいる                                |

`src/clamp.c`と`src/sensor.h`には指摘が出ないはずです。`src/sensor.c`の15行目の`count++`は、`uint8_t`のあふれとして`integer`の観点でも指摘されることがあります。

## 確かめやすいこと

- Shift_JISのファイルへの指摘が、履歴ビューで正しい行と列に出るか。日本語のコメントを含む行で、列がずれないか
- `calibration.bin`が対象から外れ、結果に出てこないか
- `comment`の観点が、コメントの誤字や言い回しを指摘していないか
