-- Duration by node: p50 / p95 / max of factory.node spans, in milliseconds
-- fake = the run used the fake engine; such rows are labelled, never merged with real ones.
SELECT node,
       coalesce(role, '(none)') AS role,
       fake,
       count(*) AS runs,
       quantile_cont(duration_ms, 0.5) AS p50_ms,
       quantile_cont(duration_ms, 0.95) AS p95_ms,
       max(duration_ms) AS max_ms
FROM nodes
GROUP BY ALL
ORDER BY fake, p95_ms DESC, node, role;
