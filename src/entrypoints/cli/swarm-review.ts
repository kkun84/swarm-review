import packageJson from "../../../package.json" with { type: "json" }
import { main } from "../../layers/node/cli.ts"

process.exitCode = await main(process.argv.slice(2), process.cwd(), packageJson.version)
