-- Which gate fails first: within each gates run (same parent span), the earliest failing gate
WITH failures AS (
  SELECT *, row_number() OVER (PARTITION BY trace_id, coalesce(parent_span_id, '') ORDER BY start_ms, span_id) AS rn
  FROM gates WHERE exit IN (1, 2)
)
SELECT gate,
       count(*) AS times_first,
       count(*) / sum(count(*)) OVER () AS share
FROM failures WHERE rn = 1
GROUP BY gate
ORDER BY times_first DESC, gate;
