import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { basename, join, relative, resolve, sep } from "node:path"

const SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "dist",
  "out",
  ".ref",
  ".vscode-test",
  "coverage",
  ".direnv",
  ".fallow",
  ".mutator",
  ".oracle-gaps",
  ".rumdl_cache",
  "playwright-report",
  "test-results"
])

const VENDORED_DIRS: ReadonlyArray<string> = [["tools", "oxlint", "anti-slop"].join(sep)]

const isVendored = (root: string, file: string): boolean => {
  const path = relative(root, file)

  return VENDORED_DIRS.some((dir) => path.startsWith(dir + sep))
}

const LOCKFILES: ReadonlySet<string> = new Set(["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lockb"])

export const isLockfileName = (name: string): boolean => LOCKFILES.has(name) || name.endsWith(".lock")

const walk = (dir: string, out: string[]): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      walk(join(dir, entry.name), out)
    } else if (entry.isFile() && !isLockfileName(entry.name)) {
      out.push(join(dir, entry.name))
    }
  }
}

const collect = (path: string, out: string[]): void => {
  const stat = lstatSync(path, { throwIfNoEntry: false })

  if (stat?.isDirectory() === true) {
    walk(path, out)
  } else if (stat?.isFile() === true && !isLockfileName(basename(path))) {
    out.push(path)
  }
}

export interface CliRun {
  readonly output: string
  readonly exitCode: number
}

export const listFiles = (paths: ReadonlyArray<string>, root: string): ReadonlyArray<string> => {
  const out: string[] = []

  for (const path of paths.length > 0 ? paths : [root]) {
    collect(resolve(path), out)
  }

  return out.filter((file) => !isVendored(root, file))
}

export const report = (name: string, lines: ReadonlyArray<string>, remedy = ""): CliRun =>
  lines.length === 0
    ? { output: `${name}: no violations found\n`, exitCode: 0 }
    : {
        output: `${lines.join("\n")}\n${name}: ${lines.length} violation(s) found\n${remedy === "" ? "" : `${remedy}\n`}`,
        exitCode: 1
      }

export const runAsCli = (run: (args: ReadonlyArray<string>) => CliRun): void => {
  const { output, exitCode } = run(process.argv.slice(2))
  process.stdout.write(output)
  process.exitCode = exitCode
}

export interface LocatedFinding {
  readonly line: number
  readonly column: number
  readonly message: string
}

export const lintFiles = (
  name: string,
  args: ReadonlyArray<string>,
  root: string,
  accepts: (file: string) => boolean,
  inspect: (file: string, content: string) => ReadonlyArray<LocatedFinding>,
  remedy = ""
): CliRun => {
  const files = listFiles(
    args.filter((arg) => !arg.startsWith("--")),
    root
  ).filter((file) => accepts(file))

  const lines = files.flatMap((file) => {
    const display = relative(root, file) || file

    return inspect(file, readFileSync(file, "utf8")).map((finding) => `${display}:${finding.line}:${finding.column}: ${finding.message}`)
  })

  return report(name, lines, remedy)
}

export const typeScriptUnder =
  (root: string, scopes: ReadonlyArray<ReadonlyArray<string>>, includeTests: boolean) =>
  (file: string): boolean => {
    const path = relative(root, file)

    return (
      scopes.some((parts) => path.startsWith(parts.join(sep) + sep)) && path.endsWith(".ts") && (includeTests || !path.endsWith(".test.ts"))
    )
  }
