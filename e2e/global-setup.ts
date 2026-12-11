import { downloadAndUnzipVSCode } from "@vscode/test-electron"

export default async (): Promise<void> => {
  process.env["VSCODE_EXECUTABLE"] ??= await downloadAndUnzipVSCode("stable")
}
