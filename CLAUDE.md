@AGENTS.md

# Claude Code adapter

Only what is specific to Claude Code. Nothing here restates `AGENTS.md`.

## How the factory runs Claude Code

`factory/src/engines/claude-code.ts` invokes `claude -p --output-format json`
with the role file as `--append-system-prompt`, a per-role model from
`factory.config.json`, and a tool allowlist from the role's frontmatter. Budget
and timeout are enforced by the orchestrator, not by this process.

## Telemetry

Claude Code exports its own OpenTelemetry when these are set (CI sets them in
`factory.yml`):

```
CLAUDE_CODE_ENABLE_TELEMETRY=1
OTEL_METRICS_EXPORTER=otlp
OTEL_LOGS_EXPORTER=otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
```

The factory's receiver (`npm run collector`) accepts JSON only and answers 415
to protobuf, so a misconfigured protocol is loud rather than silent.

## Interactive sessions

When a person drives Claude Code here directly, run `npm run gates -- --tier
fast` before claiming anything works, and `--tier full` before pushing.
