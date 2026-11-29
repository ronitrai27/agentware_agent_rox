// Which MCP tools the integration subagent may call. Read-only, by name, per server. A tool a server
// adds later is NOT allowed until it is listed here: an allowlist, never a denylist.
//
// Lists made from each server's live tools/list (Better Stack 29 tools, Sentry 76, Vercel's docs).
// Left out on purpose: anything that creates, changes or deletes (call_write_tool, update_issue,
// create_deployment, ...), tools that start paid or long work (analyze_issue_with_seer), and tools
// that return user recordings, files or keys (get_replay_details, get_event_attachment, find_dsns).
import type { StructuredToolInterface } from "@langchain/core/tools";

export type McpSource = "betterstack" | "sentry" | "vercel";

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
};

/** Keeps only the allowlisted tools. Enforced in code; the model never sees the rest. */
export function readOnlyTools<T extends StructuredToolInterface>(
  source: McpSource,
  tools: T[],
): T[] {
  const allowed = new Set(READ_ONLY_TOOLS[source]);
  return tools.filter((t) => allowed.has(t.name));
}
