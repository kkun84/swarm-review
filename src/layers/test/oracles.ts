export const observeOutcome = (observe: (checkpoint: string, value: unknown) => void, checkpoint: string, run: () => unknown): void => {
  try {
    observe(checkpoint, run())
  } catch (error) {
    observe(checkpoint, { threw: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
  }
}
