-- Gate failure rates: exit 1 or 2 is a failure; exit 3 (did not run) is excluded from the rate, never counted as a pass
SELECT gate,
       coalesce(tier, '(none)') AS tier,
       count(*) AS runs,
       count(*) FILTER (WHERE exit IN (1, 2)) AS failed,
       count(*) FILTER (WHERE exit = 3) AS did_not_run,
       count(*) FILTER (WHERE exit IN (1, 2)) / nullif(count(*) FILTER (WHERE exit IN (0, 1, 2)), 0) AS fail_rate
FROM gates
GROUP BY ALL
ORDER BY fail_rate DESC NULLS LAST, gate, tier;
