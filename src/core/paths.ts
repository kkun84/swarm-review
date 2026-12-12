export const isSafeRelativePath = (path: string): boolean =>
  !path.includes("\\") &&
  !/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(path) &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")

export const normalizePath = (path: string): string => {
  const unified = path.replaceAll("\\", "/")

  const body = unified
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/")

  return unified.startsWith("/") ? `/${body}` : body
}

export const isWorkspacePath = (path: string): boolean => path === "" || isSafeRelativePath(path)

export const joinPath = (...parts: ReadonlyArray<string>): string =>
  parts
    .filter((part) => part !== "")
    .join("/")
    .replaceAll(/\/{2,}/gu, "/")

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1)

export const isWithin = (path: string, folder: string): boolean => folder === "" || path === folder || path.startsWith(`${folder}/`)

export const isDirectChild = (path: string, parent: string): boolean =>
  path.startsWith(`${parent}/`) && isSafeRelativePath(path) && !path.slice(parent.length + 1).includes("/")

const CURRENT_FOLDER = "./"

export const pathToUri = (path: string): string =>
  path === ""
    ? CURRENT_FOLDER
    : path
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/")

export const folderUri = (path: string): string => (path === "" ? CURRENT_FOLDER : `${pathToUri(path)}/`)
