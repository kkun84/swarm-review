import { describe, expect, it } from "vitest"
import { replyFrom } from "../layers/test/runs.ts"
import { findingTable, toCsv, toTsv } from "./finding-table.ts"
import type { FindingView } from "./replies.ts"

const view = (overrides: Partial<FindingView>): FindingView => ({
  guid: "g",
  file: "src/app/main.c",
  startLine: 12,
  endLine: 14,
  criterion: "criteria/naming.md",
  level: "warning",
  message: "名前が分かりにくい。",
  state: "open",
  requiresAction: true,
  replies: [],
  ...overrides
})

const commented = {
  id: "00000300-0000-4000-8000-000000000000",
  time: "2026-12-13T01:00:00.000Z",
  author: { name: "suzuki", kind: "person" as const },
  action: "comment" as const,
  text: "見た。"
}

const comment = replyFrom(commented)

describe("findingTable", () => {
  it("見出しの行のあとに、指摘1件を1行にして並べる", () => {
    expect(findingTable([view({})])).toStrictEqual([
      ["ファイル", "行", "観点", "重さ", "指摘の文", "状態", "理由", "対応した人", "日時"],
      ["src/app/main.c", "12", "criteria/naming.md", "warning", "名前が分かりにくい。", "オープン", "", "", ""]
    ])
  })

  it("対応した人と日時には、状態を最後に変えた返信を使う", () => {
    const completed = replyFrom({
      id: "00000101-0000-4000-8000-000000000000",
      time: "2026-12-13T02:00:00.000Z",
      author: { name: "GitHub Copilot", kind: "agent" },
      action: "complete",
      text: "直した。"
    })

    const [, row] = findingTable([
      view({
        state: "completed",
        replies: [
          comment,
          completed,
          replyFrom({ ...commented, id: "00000201-0000-4000-8000-000000000000", time: "2026-12-13T03:00:00.000Z" })
        ]
      })
    ])

    expect(row).toStrictEqual([
      "src/app/main.c",
      "12",
      "criteria/naming.md",
      "warning",
      "名前が分かりにくい。",
      "クローズ(完了)",
      "",
      "GitHub Copilot",
      "2026-12-13 11:00"
    ])
  })

  it("予定なしとしてクローズした指摘には理由を出す", () => {
    const notPlanned = replyFrom({ ...commented, id: "00000202-0000-4000-8000-000000000000", text: "仕様どおり。", action: "dismiss" })
    const [, row] = findingTable([view({ level: "error", state: "not_planned", reason: "仕様どおり。", replies: [notPlanned] })])

    expect(row).toStrictEqual([
      "src/app/main.c",
      "12",
      "criteria/naming.md",
      "error",
      "名前が分かりにくい。",
      "クローズ(予定なし)",
      "仕様どおり。",
      "suzuki",
      "2026-12-13 10:00"
    ])
  })

  it("再オープンした指摘には、対応した人と日時を出さない", () => {
    const reopened = replyFrom({ ...commented, id: "00000203-0000-4000-8000-000000000000", action: "reopen" })

    const [, row] = findingTable([
      view({ replies: [replyFrom({ ...commented, id: "00000204-0000-4000-8000-000000000000", action: "complete" }), reopened] })
    ])

    expect(row?.slice(5)).toStrictEqual(["オープン", "", "", ""])
  })
})

describe("toCsv", () => {
  it("ExcelがUTF-8と分かるようにBOMを付け、全てのセルを二重引用符で囲んでCRLFで区切る", () => {
    expect(
      toCsv([
        ["a", "b"],
        ["c", "d"]
      ])
    ).toBe('﻿"a","b"\r\n"c","d"\r\n')
  })

  it("二重引用符を重ね、改行とカンマはセルの中に残す", () => {
    expect(toCsv([['"x", y\nz']])).toBe('﻿"""x"", y\nz"\r\n')
  })

  it("Excelが式として読む文字で始まるセルは、先頭に'を付けて文字にする", () => {
    expect(toCsv([["=1+1", "+a", "-b", "@c", "\td", "\re", "f=g"]])).toBe(`﻿"'=1+1","'+a","'-b","'@c","'\td","'\re","f=g"\r\n`)
  })
})

describe("toTsv", () => {
  it("Excelに貼れるように、タブとCRLFで区切りBOMを付けない", () => {
    expect(
      toTsv([
        ["a", "b"],
        ["c", "d"]
      ])
    ).toBe("a\tb\r\nc\td\r\n")
  })

  it("タブ、改行、二重引用符を含むセルだけを二重引用符で囲む", () => {
    expect(toTsv([["x y", "a\tb", "c\nd", 'say "hi"']])).toBe('x y\t"a\tb"\t"c\nd"\t"say ""hi"""\r\n')
  })

  it("Excelが式として読む文字で始まるセルは、先頭に'を付けて文字にする", () => {
    expect(toTsv([["=1+1", "\td"]])).toBe(`'=1+1\t"'\td"\r\n`)
  })
})
