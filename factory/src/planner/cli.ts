// File improvement-planner output as GitHub issues.
//
//   node factory/src/planner/cli.ts --from <planner.json> [--run-id <id>] [--dry-run]
//
// <planner.json> is the improvement-planner verdict ({"edits":[...]}).
// Exit 0 filed (or printed) · 1 a create failed · 2 unreadable input / could not list.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { toIssues, fileIssues, type PlannedEdit } from './issues.ts';
import { runProcess } from '../engines/process.shell.ts';

const { values } = parseArgs({ options: { from: { type: 'string' }, 'run-id': { type: 'string' }, 'dry-run': { type: 'boolean' } } });
if (!values.from) { process.stderr.write('planner: --from <planner.json> is required\n'); process.exit(2); }
let edits: PlannedEdit[];
try { edits = JSON.parse(readFileSync(values.from, 'utf8')).edits; if (!Array.isArray(edits)) throw new Error('no edits array'); }
catch (e) { process.stderr.write(`planner: ${(e as Error).message}\n`); process.exit(2); }
const gh = (args: string[]) => runProcess('gh', args);
const r = await fileIssues(gh, toIssues(edits, values['run-id'] ?? 'manual'), !!values['dry-run'], (s) => process.stdout.write(s + '\n'));
process.stdout.write(JSON.stringify(r) + '\n');
process.exit(r.ok ? 0 : r.created.length ? 1 : 2);
