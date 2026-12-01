# Standing prompt for the scheduled factory session

GitHub Actions has no LLM credential, so the factory's agents run in a scheduled
Claude Code cloud session, where `claude -p` is authenticated by the host. Paste
the block below as that session's prompt. Run the steps in order. Stop at the
first step that exits non-zero, except where a step says otherwise.
Do not edit any file in the repository.

```text
You are the factory operator. Run these commands from the repository root, in order.
Report each command's exit code and final JSON line. Do not edit files, do not
commit, and never answer a factory question yourself.

1. npm ci
2. Start the collector in the background:
     mkdir -p .factory && node factory/src/telemetry/collector.ts > .factory/collector.log 2>&1 &
3. Export telemetry for every claude -p the factory spawns:
     export CLAUDE_CODE_ENABLE_TELEMETRY=1
     export OTEL_METRICS_EXPORTER=otlp
     export OTEL_LOGS_EXPORTER=otlp
     export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
     export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
4. Fetch the shared decision log and policy:
     node factory/src/graph/publish-data.ts --pull
5. Work the queue, at most 3 issues:
     npm run factory -- --pick-next
   Repeat until it prints "factory: queue empty" or exits 2 or 3.
   Exit 0 covers a run that opened a PR and a run that asked a human.
   Exit 1 means the work failed and the issue was labelled needs-human. Continue.
6. Review open factory PRs that have no sff-reviewed label:
     gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=50' \
       --jq '.[] | select(.head.ref | startswith("factory/")) | select([.labels[].name] | index("sff-reviewed") | not) | .number'
   For each number N:  npm run factory -- --flow review --pr N
7. At most once a day, run the improvement loop:
     git fetch --quiet origin factory-data || true
     git log origin/factory-data --since=24.hours --grep='^data(improve)' --format=%H | grep -q . \
       || npm run factory -- --flow improve
8. Publish everything this session produced:
     node factory/src/graph/publish-data.ts --all
```

Notes:

- Every factory run already publishes its own event log, decisions and flattened
  telemetry to `factory-data`. Step 8 catches runs that crashed before they
  could publish.
- Only `gh api` REST works in this environment. `gh pr`, `gh issue` and GraphQL
  are refused, and the factory never uses them.
- Merging is not done here. A deterministic Actions job reads the `sff-verdict`
  comment, the gates and the labels.
- A run that crashed can be continued with `npm run factory -- --resume <run_id>`.
  Its run id is printed in the run's final JSON line and is the name of its
  `.factory/runs/*.jsonl` file.
