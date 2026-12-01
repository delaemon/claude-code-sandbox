-- Sample-app services: p50 / p95 latency and error rate by service and span name (everything not factory.* / gen_ai.*)
-- error = span status error, or http.response.status_code >= 500
SELECT service,
       name,
       count(*) AS spans,
       quantile_cont(duration_ms, 0.5) AS p50_ms,
       quantile_cont(duration_ms, 0.95) AS p95_ms,
       count(*) FILTER (WHERE status = 'error' OR coalesce(an(attrs, 'http.response.status_code'), 0) >= 500)
         / count(*) AS error_rate
FROM spans
WHERE name NOT LIKE 'factory.%' AND name NOT LIKE 'gen_ai.%'
GROUP BY ALL
ORDER BY p95_ms DESC, service, name;
