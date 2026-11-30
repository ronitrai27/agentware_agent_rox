# Spikes

Sentry issues have no "spike" field: `trend.spike:>0` is not valid search syntax.

To find what spiked:
1. `search_issues` with query `is:unresolved`, sort `freq`, period `24h` (or `1h` for "right now").
2. Compare each issue's event count in the window with its total count.
3. For one issue over time, `search_issue_events`. For error volume across the project, `search_errors` with a count over time.

Say which window you used. If nothing matches, say there were no unresolved issues in that window.
