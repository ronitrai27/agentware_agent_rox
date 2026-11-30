---
name: grafana-observability
description: Query Grafana Cloud metrics (PromQL), logs (LogQL), traces (TraceQL), alert rules and their state, incidents and dashboards. Use for what is firing, latency or error rates, log searches, traces, or a dashboard's panels.
metadata:
  rox-app: grafana
---

# Grafana observability

Find data sources first when you need a uid: `list_datasources` (type prometheus, loki or tempo). Always say the time range you queried, and prefer aggregated queries (rate, count_over_time) over raw dumps.

## Steps
1. "Is anything firing" means alert rules, not incidents: `alerting_rules_read` (state firing, pending, normal), then `list_alert_groups`.
2. Metrics, logs or traces: read [queries](references/queries.md).
3. Incidents: `list_incidents`, then `get_incident`.
4. Dashboards: `search_dashboards`, then `get_dashboard_summary` or `get_dashboard_panel_queries`.
