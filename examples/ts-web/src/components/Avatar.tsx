import type { User } from "../api"

export function Avatar({ user }: { user: User }) {
  return <img src={user.avatarUrl as string} width={32} height={32} />
}
