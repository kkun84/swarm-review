import { useEffect, useState } from "react"
import { saveFavorite, searchUsers, type User } from "../api"
import { Avatar } from "./Avatar"

export function UserSearch() {
  const [query, setQuery] = useState("")
  const [users, setUsers] = useState<User[]>([])

  useEffect(() => {
    searchUsers(query).then(setUsers)
  }, [query])

  const exact = users.find((user) => user.name === query)!

  return (
    <div>
      <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="名前で探す" />
      <p>完全に一致した人: {exact.name}</p>
      <ul>
        {users.map((user) => (
          <li key={user.id}>
            <Avatar user={user} />
            {user.name}
            <div className="star" onClick={() => saveFavorite(user.id)}>
              ★
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
