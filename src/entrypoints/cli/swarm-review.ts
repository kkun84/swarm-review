import packageJson from "../../../package.json" with { type: "json" }
import { main } from "../../layers/node/cli.ts"

const result = await main(process.argv.slice(2), process.cwd(), packageJson.version)

process.stdout.write(`${JSON.stringify(result.output, undefined, 2)}\n`)

process.exitCode = result.exitCode
