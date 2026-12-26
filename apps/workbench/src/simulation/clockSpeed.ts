import { DEFAULT_CLOCK_FREQUENCY } from "../../../../sdk/typescript/index.ts";

/** Full speed asks both schedulers for their smallest interval (1 ns).
 * Keep the mode separate so we can remember the previous finite cap when
 * returning from uncapped mode, and never confuse typing 1e9 with MAX. */
export interface ClockSpeed {
  limit: number;
  full: boolean;
}

export const defaultSpeed: ClockSpeed = {
  limit: DEFAULT_CLOCK_FREQUENCY,
  full: false,
};

export function requestedFrequency(speed: ClockSpeed = defaultSpeed) {
  return speed.full ? 1e9 : speed.limit;
}
