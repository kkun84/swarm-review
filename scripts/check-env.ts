import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"

// Node.jsの版は.node-versionに、pnpmの版はpackage.jsonのpackageManagerに、hkの版はmise.tomlに書く。
// NixとWindowsのCIはこの版を入れる決まりにしてある。食い違っていたら、ここで止める。
// engines.nodeは範囲にしてある。完全に固定すると、Node.jsを自前で用意するDependabotが動かないため。
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null
const asString = (value: unknown): string => (typeof value === "string" ? value : "")

const parsed: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const manifest = isRecord(parsed) ? parsed : {}
const expectedNode = readFileSync(new URL("../.node-version", import.meta.url), "utf8").trim()
const packageManager = asString(manifest["packageManager"])
const expectedPnpm = packageManager.startsWith("pnpm@") ? packageManager.slice("pnpm@".length) : ""

const found = spawnSync("pnpm", ["--version"], { encoding: "utf8", shell: process.platform === "win32" })
// pnpmが設定の案内などを同じ標準出力に書くことがあるので、版の形をした行だけを拾う。
const versionLine = /^\d+\.\d+\.\d+$/
const foundPnpm = found.stdout
  .split("\n")
  .map((line) => line.trim())
  .reduce((last, line) => (versionLine.test(line) ? line : last), "")

// mise.tomlの`hk = "x.y.z"`の行から、hkの版を読む。
const expectedHk = /^hk\s*=\s*"([^"]+)"/mu.exec(readFileSync(new URL("../mise.toml", import.meta.url), "utf8"))?.[1] ?? ""
const hk = spawnSync("hk", ["--version"], { encoding: "utf8", shell: process.platform === "win32" })
const foundHk = /\d+\.\d+\.\d+/u.exec(hk.stdout ?? "")?.[0] ?? ""

const problems: string[] = []

if (expectedNode === "" || process.versions.node !== expectedNode) {
  problems.push(`node: .node-version=${expectedNode || "(未設定)"} / 実際=${process.versions.node}`)
}

if (expectedPnpm === "" || foundPnpm !== expectedPnpm) {
  const actual = foundPnpm === "" ? `(取得できませんでした: 終了コード${found.status ?? "不明"})` : foundPnpm
  problems.push(`pnpm: packageManager=pnpm@${expectedPnpm || "(未設定)"} / 実際=${actual}`)
}

if (expectedHk === "" || foundHk !== expectedHk) {
  problems.push(`hk: mise.toml=${expectedHk || "(未設定)"} / 実際=${foundHk || "(見つかりません。mise installで入れてください)"}`)
}

if (problems.length > 0) {
  process.stderr.write("開発環境の版が.node-version、package.json、mise.tomlと一致しません。\n")
  process.stderr.write(`${problems.join("\n")}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`開発環境はnode ${expectedNode}、pnpm ${expectedPnpm}、hk ${expectedHk}で揃っています。\n`)
}
