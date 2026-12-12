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

const PARENT = ".."

export const relativePath = (path: string): string | undefined => {
  const unified = path.replaceAll("\\", "/")
  if (unified.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(unified)) {
    return undefined
  }
  const segments: Array<string> = []
  for (const segment of unified.split("/")) {
    if (segment === PARENT && segments.length > 0 && segments.at(-1) !== PARENT) {
      segments.pop()
    } else if (segment !== "" && segment !== ".") {
      segments.push(segment)
    }
  }
  return segments.join("/")
}

export const isWorkspacePath = (path: string): boolean => path === "" || isSafeRelativePath(path)

export const joinPath = (...parts: ReadonlyArray<string>): string =>
  parts
    .filter((part) => part !== "")
    .join("/")
    .replaceAll(/\/{2,}/gu, "/")

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1)

export const isDirectChild = (path: string, parent: string): boolean =>
  path.startsWith(`${parent}/`) && isSafeRelativePath(path) && !path.slice(parent.length + 1).includes("/")
