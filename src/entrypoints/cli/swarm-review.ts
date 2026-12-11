/**
 * スキルの書き出しスクリプトの入口。`skills/swarm-review/scripts/swarm-review.mjs`としてESMで出力する。
 * 依存パッケージなしにNode.jsだけで動く。
 */
import packageJson from "../../../package.json" with { type: "json" }
import { main } from "../../layers/node/cli.ts"

process.exitCode = await main(process.argv.slice(2), process.cwd(), packageJson.version)
