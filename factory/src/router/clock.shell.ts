// The router's clock and id source. Shell file: the only place in
// factory/src/router allowed to read the time or draw randomness.
import { randomUUID } from 'node:crypto';

export const isoNow = () => new Date().toISOString();
export const nowMs = () => Date.now();
export const newId = () => randomUUID();
