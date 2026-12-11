import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"

const REPO_ROOT = resolve(import.meta.dirname, "..")

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined)

const checkSteps = (packageJson: string): ReadonlyArray<string> => {
  const check = field(field(JSON.parse(packageJson), "scripts"), "check")
  return typeof check === "string" ? check.split("&&").map((step) => step.trim().replace(/^pnpm -s /u, "pnpm ")) : []
}

const jobRuns = (workflow: string, job: string): ReadonlyArray<string> => {
  const steps = field(field(field(parse(workflow), "jobs"), job), "steps")
  return Array.isArray(steps)
    ? steps.flatMap((step: unknown) => {
        const run = field(step, "run")
        return typeof run === "string" ? [run.trim()] : []
      })
    : []
}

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
