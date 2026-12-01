/** Milliseconds since some epoch. Injected: pure code never reads a clock. */
export type Clock = () => number;
/** Uniform in [0, 1). Injected: pure code never reads a random source. */
export type Rng = () => number;
