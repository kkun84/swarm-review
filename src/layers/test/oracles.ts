import { oracleProperty as register, type OraclePropertyOptions } from "@tanstack/oracles"

type Options<THistory, TExpected, TPlan> = OraclePropertyOptions<THistory, TExpected, TPlan>

type Calibration<THistory, TExpected, TPlan> = NonNullable<Options<THistory, TExpected, TPlan>["calibrations"]>[number]

export const oracleProperty = <const THistory, TExpected, TPlan = THistory>(
  options: Omit<Options<THistory, TExpected, TPlan>, "calibrations">,
  calibrations: readonly [Calibration<THistory, TExpected, TPlan>, ...ReadonlyArray<Calibration<THistory, TExpected, TPlan>>]
): void => {
  register({ ...options, calibrations })
}

export const observeOutcome = (observe: (checkpoint: string, value: unknown) => void, checkpoint: string, run: () => unknown): void => {
  try {
    observe(checkpoint, run())
  } catch (error) {
    observe(checkpoint, { threw: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
  }
}
