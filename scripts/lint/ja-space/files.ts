import { extname } from "node:path"
import { listFiles } from "../shared/files.ts"
import { type MaskMode, modeForExtension } from "./rule.ts"

export interface FoundFile {
  readonly path: string
  readonly mode: MaskMode
}

export const findFiles = (paths: ReadonlyArray<string>, root: string): ReadonlyArray<FoundFile> =>
  listFiles(paths, root).flatMap((path) => {
    const mode = modeForExtension(extname(path))

    return mode === null ? [] : [{ path, mode }]
  })
