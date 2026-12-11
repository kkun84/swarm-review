import { Context } from "effect"
import type { Effect } from "effect"
import type { FileAccessFailed, NoWorkspaceFolder } from "./errors.ts"
import type { ViewerSettings } from "./settings.ts"

export interface DirectoryEntry {
  readonly name: string
  readonly directory: boolean
}

/**
 * 1つのフォルダを根にしたファイルの読み書き。パスは根からの相対パスで、区切りは`/`。
 *
 * 拡張機能ではワークスペースの最初のフォルダ、スキルの書き出しスクリプトでは作業ディレクトリが根になる。
 */
export class FileStore extends Context.Service<
  FileStore,
  {
    readonly read: (path: string) => Effect.Effect<Uint8Array, FileAccessFailed | NoWorkspaceFolder>
    /** 親フォルダが無ければ作る。 */
    readonly write: (path: string, data: Uint8Array) => Effect.Effect<void, FileAccessFailed | NoWorkspaceFolder>
    /** フォルダが無ければ空。 */
    readonly list: (path: string) => Effect.Effect<ReadonlyArray<DirectoryEntry>, FileAccessFailed | NoWorkspaceFolder>
    readonly exists: (path: string) => Effect.Effect<boolean, NoWorkspaceFolder>
    /** 移動先にファイルがあれば置き換える。 */
    readonly rename: (from: string, to: string) => Effect.Effect<void, FileAccessFailed | NoWorkspaceFolder>
    /** フォルダなら中身ごと消す。無ければ何もしない。 */
    readonly remove: (path: string) => Effect.Effect<void, FileAccessFailed | NoWorkspaceFolder>
  }
>()("swarm-review/FileStore") {}

/** 暗号論的な乱数。 */
export class Entropy extends Context.Service<
  Entropy,
  {
    readonly bytes: (count: number) => Effect.Effect<ReadonlyArray<number>>
  }
>()("swarm-review/Entropy") {}

/** 検証済みの設定。 */
export class Settings extends Context.Service<
  Settings,
  {
    readonly read: Effect.Effect<ViewerSettings>
  }
>()("swarm-review/Settings") {}
