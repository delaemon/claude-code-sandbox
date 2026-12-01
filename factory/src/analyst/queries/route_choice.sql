-- Route choice distribution (factory.route spans)
SELECT coalesce(choice, '(none)') AS choice,
       coalesce(reason, '(none)') AS reason,
       count(*) AS routes,
       count(*) / sum(count(*)) OVER () AS share,
       avg(confidence) AS mean_confidence
FROM routes
GROUP BY ALL
ORDER BY routes DESC, choice, reason;
