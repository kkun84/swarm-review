import { describe, expect, it } from "vitest"
import {
  FileAccessFailed,
  InvalidCommandArguments,
  InvalidCriteria,
  InvalidFindings,
  InvalidManifest,
  InvalidTarget,
  MissingFindings,
  NoCriteria,
  NotARun,
  NoWorkspaceFolder,
  UnexpectedFailure
} from "./errors.ts"

describe("エラーの型", () => {
  it.each([
    ["NoWorkspaceFolder", new NoWorkspaceFolder(), {}],
    ["FileAccessFailed", new FileAccessFailed({ path: "a.c", detail: "d" }), { path: "a.c", detail: "d" }],
    ["NoCriteria", new NoCriteria({ folder: "rc" }), { folder: "rc" }],
    ["InvalidTarget", new InvalidTarget({ detail: "d" }), { detail: "d" }],
    ["InvalidCriteria", new InvalidCriteria({ paths: ["a"] }), { paths: ["a"] }],
    ["InvalidManifest", new InvalidManifest({ workDirectory: "w", detail: "d" }), { workDirectory: "w", detail: "d" }],
    ["InvalidFindings", new InvalidFindings({ errors: ["e"], missing: ["m"] }), { errors: ["e"], missing: ["m"] }],
    ["MissingFindings", new MissingFindings({ criteria: ["c"] }), { criteria: ["c"] }],
    ["InvalidCommandArguments", new InvalidCommandArguments({ command: "c", detail: "d" }), { command: "c", detail: "d" }],
    ["NotARun", new NotARun({ file: "r.sarif" }), { file: "r.sarif" }],
    ["UnexpectedFailure", new UnexpectedFailure({ command: "c" }), { command: "c" }]
  ])("%sは、catchTagで受けられる名前と、渡した項目を持つ", (tag, error, fields) => {
    expect(error._tag).toBe(tag)
    expect(error).toMatchObject(fields)
  })
})
