-- Attempts to green: per run and node, the first attempt whose outcome was pass ("never" if none)
-- fake = the run used the fake engine; such rows are labelled, never merged with real ones.
WITH per_run AS (
  SELECT trace_id, node, any_value(role) AS role, bool_or(fake) AS fake,
         min(attempt) FILTER (WHERE outcome = 'pass') AS first_pass
  FROM nodes GROUP BY trace_id, node
)
SELECT node,
       coalesce(role, '(none)') AS role,
       fake,
       coalesce(CAST(first_pass::INTEGER AS VARCHAR), 'never') AS attempts_to_green,
       count(*) AS runs
FROM per_run
GROUP BY node, role, fake, first_pass
ORDER BY node, role, fake, first_pass NULLS LAST;
