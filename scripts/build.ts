import { mkdir, rm, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { rolldown } from "rolldown"

interface Target {
  readonly input: string
  readonly output: string
  readonly minify: boolean
}

const targets: ReadonlyArray<Target> = [
  { input: "src/entrypoints/extension/extension.ts", output: "dist/extension.js", minify: true },
  {
    input: "src/entrypoints/cli/swarm-review.ts",
    output: "skills/swarm-review/scripts/swarm-review.mjs",
    minify: false
  }
]

const path = (relative: string): string => fileURLToPath(new URL(`../${relative}`, import.meta.url))

const bundle = async (target: Target): Promise<void> => {
  const build = await rolldown({ input: path(target.input), platform: "node", external: ["vscode"], logLevel: "warn" })

  try {
    const { output } = await build.generate({
      format: "esm",
      minify: target.minify,
      comments: { legal: false },
      codeSplitting: false
    })

    await mkdir(path(target.output.replace(/\/[^/]+$/u, "")), { recursive: true })
    await writeFile(path(target.output), output[0].code)
  } finally {
    await build.close()
  }
}

await rm(path("dist"), { recursive: true, force: true })

await rm(path("skills/swarm-review/scripts"), { recursive: true, force: true })

await Promise.all(targets.map((target) => bundle(target)))
