// The only file in telemetry/ and analyst/ that reads the wall clock or arms a
// timer. Everything else takes a `Clock` so it can be tested with a fixed time.

export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/** Resolve after `ms`, without keeping the process alive. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref();
  });
}

/** Run `fn` after `ms` unless cancelled; never keeps the process alive. */
export function deadline(ms: number, fn: () => void): () => void {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
}
