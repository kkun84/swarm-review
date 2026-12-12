import type { ReactNode } from "react"

interface ButtonProps {
  readonly label: string
  readonly onPress: () => void
  readonly children?: ReactNode
}

export function Button({ label, onPress, children }: ButtonProps) {
  return (
    <button type="button" aria-label={label} onClick={onPress}>
      {children ?? label}
    </button>
  )
}
