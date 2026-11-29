// Which MCP tools the integration subagent may call. Read-only, by name, per server. A tool a server
// adds later is NOT allowed until it is listed here: an allowlist, never a denylist.
//
// Lists made from each server's live tools/list (Better Stack 29 tools, Sentry 76, Vercel's docs).
// Left out on purpose: anything that creates, changes or deletes (call_write_tool, update_issue,
// create_deployment, ...), tools that start paid or long work (analyze_issue_with_seer), and tools
// that return user recordings, files or keys (get_replay_details, get_event_attachment, find_dsns).
import type { StructuredToolInterface } from "@langchain/core/tools";

export type McpSource = "betterstack" | "sentry" | "vercel" | "grafana";

export const READ_ONLY_TOOLS: Record<McpSource, readonly string[]> = {
  betterstack: [
    // Better Stack discloses most of its tools on demand: search, describe, then run a READ tool.
    "search_tools",
    "get_tool",
    "call_read_tool",
    "incidents",
    "incident",
    "incident_timeline",
    "incident_comments",
    "monitors",
    "monitor",
    "heartbeats",
    "on_call_schedules",
    "sources",
    "source_fields",
    "query_help",
    "errors_query_help",
    "metrics_query_help",
    "query",
    "errors",
    "error",
    "documentation",
  ],
  sentry: [
    "whoami",
    "find_projects",
    "find_teams",
    "find_releases",
    "get_release_details",
    "search_issues",
    "get_issue_details",
    "get_issue_activity",
    "get_issue_breadcrumbs",
    "get_issue_tag_values",
    "search_issue_events",
    "find_related_issues",
    "get_event_stacktrace",
    "search_errors",
    "search_logs",
    "search_traces",
    "search_metrics",
    "search_attributes",
    "get_trace_details",
    "get_span_details",
    "find_dropped_events",
    "find_monitors",
    "get_monitor_details",
    "find_uptime_monitors",
    "get_uptime_monitor_details",
    "find_metric_monitors",
    "get_metric_monitor_details",
    "find_alert_rules",
    "get_alert_rule",
    "get_sentry_resource",
    "search_docs",
    "get_doc",
  ],
  vercel: [
    "list_teams",
    "list_projects",
    "get_project",
    "list_deployments",
    "get_deployment",
    "get_deployment_build_logs",
    "list_deployment_events",
    "get_runtime_errors",
    "get_runtime_logs",
    "get_observability_schema",
    "get_project_trace",
    "search_vercel_documentation",
    // Changes nothing in Vercel: returns a link the USER opens to grant this sign-in a team's scope.
    // Vercel's own recovery for a 403 "re-authenticate to this scope".
    "authorize_team_access",
    "authorize_team_sso",
  ],
  // Grafana Cloud's hosted MCP server (mcp.grafana.com), names from its live tools/list (119 tools,
  // 2026-11-29). Only tools that read. Rox also signs in with read scopes only (grafana:read
  // grafana:query). Left out on purpose: *_manage_* (agents, conversations, routing), resolve_*,
  // render_* and image/PDF tools, run_gcx_command, wait_for_investigation (starts work),
  // send_feedback, role and permission listings, and cloud-provider query tools Rox does not use.
  grafana: [
    // Metrics (PromQL)
    "query_prometheus",
    "query_prometheus_histogram",
    "list_prometheus_metric_names",
    "list_prometheus_metric_metadata",
    "list_prometheus_label_names",
    "list_prometheus_label_values",
    // Logs (LogQL)
    "query_loki_logs",
    "query_loki_stats",
    "query_loki_patterns",
    "list_loki_label_names",
    "list_loki_label_values",
    // Traces (Tempo)
    "search_tempo_traces",
    "get_tempo_trace",
    "query_tempo_metrics",
    "list_tempo_attribute_names",
    "list_tempo_attribute_values",
    "get_tempo_traceql_docs",
    // Alerting and incidents
    "alerting_rules_read",
    "alerting_silences_read",
    "list_alert_groups",
    "get_alert_group",
    "list_incidents",
    "get_incident",
    // Investigations (read only; starting one is left out)
    "list_investigations",
    "get_investigation",
    "get_investigation_report",
    "list_investigation_evidence",
    // Dashboards, annotations and data sources
    "search_dashboards",
    "get_dashboard_by_uid",
    "get_dashboard_summary",
    "get_dashboard_property",
    "get_dashboard_panel_queries",
    "get_annotations",
    "get_annotation_tags",
    "list_datasources",
    "get_datasource",
    "check_datasources_health",
    "search_folders",
    "get_query_examples",
    // On-call
    "list_oncall_schedules",
    "get_oncall_shift",
    "get_current_oncall_users",
    "list_oncall_teams",
    "list_oncall_users",
  ],
};

/** Top-level keys model providers refuse in a function's parameters (OpenAI answers 400). */
const TOP_LEVEL_REFUSED = ["oneOf", "anyOf", "allOf", "not", "enum", "const"];

/**
 * Makes every tool's input schema a plain object at the top level, which every model provider
 * accepts. A server may describe "one of these argument sets" with a top-level anyOf (Better
 * Stack's `documentation` does); one such tool makes the provider refuse the whole request, so no
 * tool can run. The combinator is dropped: the properties stay, and the MCP server still checks
 * the arguments itself. Zod schemas are left alone. Returns the names it changed.
 */
export function plainObjectSchemas(tools: StructuredToolInterface[]): string[] {
  const changed: string[] = [];
  for (const t of tools) {
    const s = t.schema as unknown as Record<string, unknown> | undefined;
    if (!s || typeof s !== "object") continue;
    if (typeof (s as { safeParse?: unknown }).safeParse === "function")
      continue;
    const refused = TOP_LEVEL_REFUSED.filter((k) => k in s);
    if (s.type === "object" && refused.length === 0) continue;
    const plain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s))
      if (!TOP_LEVEL_REFUSED.includes(k)) plain[k] = v;
    plain.type = "object";
    if (!plain.properties || typeof plain.properties !== "object")
      plain.properties = {};
    (t as { schema: unknown }).schema = plain;
    changed.push(t.name);
  }
  return changed;
}

/** Keeps only the allowlisted tools. Enforced in code; the model never sees the rest. */
export function readOnlyTools<T extends StructuredToolInterface>(
  source: McpSource,
  tools: T[],
): T[] {
  const allowed = new Set(READ_ONLY_TOOLS[source]);
  return tools.filter((t) => allowed.has(t.name));
}
