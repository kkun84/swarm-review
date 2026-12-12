export interface User {
  id: number
  name: string
  avatarUrl?: string
}

export async function searchUsers(query: string): Promise<User[]> {
  const response = await fetch(`/api/users?q=${encodeURIComponent(query)}`)
  const body = await response.json()
  return body.users as User[]
}

export function saveFavorite(userId: number): void {
  fetch(`/api/favorites/${userId}`, { method: "POST" })
}
