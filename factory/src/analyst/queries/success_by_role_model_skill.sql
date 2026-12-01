-- Success rate (factory.outcome = pass) of agent nodes by role, model and skill
-- model/skill/engine come from the node's direct gen_ai.invoke_agent child; "(unknown)" when it has none.
WITH calls AS (
  SELECT parent_span_id, any_value(model) AS model, any_value(skill) AS skill, any_value(engine) AS engine
  FROM agent_calls GROUP BY parent_span_id
)
SELECT n.role,
       coalesce(c.model, '(unknown)') AS model,
       coalesce(c.skill, '(unknown)') AS skill,
       coalesce(c.engine, '(unknown)') AS engine,
       count(*) AS runs,
       count(*) FILTER (WHERE n.outcome = 'pass') AS passed,
       count(*) FILTER (WHERE n.outcome = 'fail') AS failed,
       count(*) FILTER (WHERE n.outcome NOT IN ('pass', 'fail') OR n.outcome IS NULL) AS other,
       count(*) FILTER (WHERE n.outcome = 'pass') / count(*) AS success_rate
FROM nodes n LEFT JOIN calls c ON c.parent_span_id = n.span_id
WHERE n.role IS NOT NULL
GROUP BY ALL
ORDER BY n.role, model, skill, engine;
