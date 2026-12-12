import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"

const REPO_ROOT = resolve(import.meta.dirname, "..")

const PackageJson = Schema.fromJsonString(Schema.Struct({ scripts: Schema.Struct({ check: Schema.String }) }))

const Workflow = Schema.Struct({
  jobs: Schema.Record(Schema.String, Schema.Struct({ steps: Schema.Array(Schema.Struct({ run: Schema.optional(Schema.String) })) }))
})

const checkSteps = (packageJson: string): ReadonlyArray<string> =>
  Schema.decodeSync(PackageJson)(packageJson)
    .scripts.check.split("&&")
    .map((step) => step.trim().replace(/^pnpm -s /u, "pnpm "))

const jobRuns = (workflow: string, job: string): ReadonlyArray<string> =>
  (Schema.decodeUnknownSync(Workflow)(parse(workflow)).jobs[job]?.steps ?? []).flatMap((step) =>
    step.run === undefined ? [] : [step.run.trim()]
  )

describe("CIのステップ", () => {
  const steps = checkSteps(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8"))
  const workflow = readFileSync(resolve(REPO_ROOT, ".github/workflows/ci.yml"), "utf8")

  it("pnpm checkの検査を読み取れる", () => {
    expect(steps).toContain("pnpm lint")
  })

  it.each(["check", "windows"])("%sのジョブは、pnpm checkの検査を全部、1つずつのステップで動かす", (job) => {
    expect(steps.filter((step) => !jobRuns(workflow, job).includes(step))).toStrictEqual([])
  })
})
