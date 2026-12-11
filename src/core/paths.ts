/**
 * 実行ディレクトリの中の相対パス。区切りは`/`に統一する。
 */

/**
 * 相対パスとして安全か。絶対パス、スキーム付きのURI、`..`と`.`と空の区間、
 * `\`を含むものは、実行ディレクトリの外を指しうるので受け付けない。
 */
export const isSafeRelativePath = (path: string): boolean =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.includes("\\") &&
  !/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(path) &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")

/** Windowsの区切りを`/`にし、先頭の`./`と末尾の`/`を除く。 */
export const normalizePath = (path: string): string =>
  path
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/\/+$/u, "")

export const joinPath = (...parts: ReadonlyArray<string>): string =>
  parts
    .filter((part) => part !== "")
    .join("/")
    .replaceAll(/\/{2,}/gu, "/")

/** 最後の区間。 */
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
