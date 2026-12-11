// desktop版とweb版の2つのバンドルと、スキルの書き出しスクリプトを作る。
//
// desktop版はESMにする。VS Code 1.100以降は"type": "module"の拡張をESMとして読み込む。
// web版はCommonJSにし、拡張子を.cjsにする。web版の拡張ホストはESMを読めず、
// "type": "module"のパッケージで.jsにすると「ESM modules are not supported」で起動しない。
import { mkdir, rm, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { rolldown } from "rolldown"

interface Target {
  readonly input: string
  readonly output: string
  readonly platform: "node" | "browser"
  readonly format: "esm" | "cjs"
  readonly minify: boolean
}

const targets: ReadonlyArray<Target> = [
  { input: "src/entrypoints/node/extension.ts", output: "dist/node/extension.js", platform: "node", format: "esm", minify: true },
  { input: "src/entrypoints/web/extension.ts", output: "dist/web/extension.cjs", platform: "browser", format: "cjs", minify: true },
  // エージェントが中身を確かめられるように、縮めずに出力する。
  {
    input: "src/entrypoints/cli/swarm-review.ts",
    output: "skills/swarm-review/scripts/swarm-review.mjs",
    platform: "node",
    format: "esm",
    minify: false
  }
]

const path = (relative: string): string => fileURLToPath(new URL(`../${relative}`, import.meta.url))

const bundle = async (target: Target): Promise<void> => {
  const build = await rolldown({ input: path(target.input), platform: target.platform, external: ["vscode"], logLevel: "warn" })
  try {
    const { output } = await build.generate({
      format: target.format,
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
