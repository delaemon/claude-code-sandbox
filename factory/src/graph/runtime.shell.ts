// The graph's shell: clock, ids, and the append-only run event log on disk.
// Shell file by name — the only place in factory/src/graph that reads the time
// or draws randomness (CONTRACT ground rules; boundary gate).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { RunEvent } from './types.ts';

export const isoNow = () => new Date().toISOString();
export const newDecisionId = () => randomUUID();

/** Sortable and unique: 20261201T223001Z-a1b2c3. */
export function newRunId(): string {
  const t = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${t}-${randomBytes(3).toString('hex')}`;
}

/** Rule 21: one JSON line per event, appended, never rewritten. */
export function eventLog(runsDir: string, runId: string) {
  const file = join(runsDir, `${runId}.jsonl`);
  return {
    file,
    append(e: RunEvent) { mkdirSync(runsDir, { recursive: true }); appendFileSync(file, JSON.stringify(e) + '\n'); },
    read(): RunEvent[] {
      if (!existsSync(file)) return [];
      return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as RunEvent);
    },
  };
}
