export const isSafeRelativePath = (path: string): boolean =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.includes("\\") &&
  !/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(path) &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")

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

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
