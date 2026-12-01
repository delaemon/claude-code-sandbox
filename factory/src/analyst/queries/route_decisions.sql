-- Ask precision and auto-error rate, from decisions.jsonl resolutions
-- ask_precision = needed / resolved asks; auto_error_rate = wrong_auto / resolved autos. Unresolved rows are excluded from both rates.
-- with_route_span = decisions whose run has a factory.route span in the same trace as its factory.run span.
WITH d AS (
  SELECT choice, run_id, json_extract_string(resolution, '$.verdict') AS verdict FROM decisions
), traced AS (
  SELECT DISTINCT a(r.attrs, 'factory.run_id') AS run_id
  FROM spans r JOIN routes rt ON rt.trace_id = r.trace_id
  WHERE r.name = 'factory.run'
)
SELECT coalesce(d.choice, '(none)') AS choice,
       count(*) AS decisions,
       count(d.verdict) AS resolved,
       count(*) FILTER (WHERE d.verdict = 'needed') AS needed,
       count(*) FILTER (WHERE d.verdict = 'unneeded') AS unneeded,
       count(*) FILTER (WHERE d.verdict = 'wrong_auto') AS wrong_auto,
       count(t.run_id) AS with_route_span,
       CASE WHEN d.choice = 'ask'
            THEN count(*) FILTER (WHERE d.verdict = 'needed') / nullif(count(d.verdict), 0) END AS ask_precision,
       CASE WHEN d.choice = 'auto'
            THEN count(*) FILTER (WHERE d.verdict = 'wrong_auto') / nullif(count(d.verdict), 0) END AS auto_error_rate
FROM d LEFT JOIN traced t ON t.run_id = d.run_id
GROUP BY d.choice
ORDER BY choice;
