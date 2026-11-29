// Sentry's hosted MCP server: how Rox QUERIES Sentry (issues, events, traces, logs, releases).
// Webhooks wake the pipeline; this is only for answering questions. It uses the same SENTRY_AUTH_TOKEN
// as the Web API, sent from the server and never shown to a model.
//
// Auth: `Authorization: Bearer` is reserved for Sentry's own MCP OAuth. A Sentry user auth token goes
// in the `Sentry-Bearer` scheme instead (getsentry/toolkit README, "direct remote auth").
// Scope: /mcp/<org>/<project> pins every tool to the user's connected project and hides discovery tools.
import { MCPAdapter } from "@langchain/mcp-adapters";
import type { SentryEnv } from "./sentry";

export const SENTRY_MCP_URL = "https://mcp.sentry.dev/mcp";

export function sentryMcpUrl(scope: { org: string; project?: string }) {
  const base = (process.env.SENTRY_MCP_URL?.trim() || SENTRY_MCP_URL).replace(
    /\/$/,
    "",
  );
  const path = [scope.org, scope.project]
    .filter(Boolean)
    .map((p) => encodeURIComponent(p as string))
    .join("/");
  return `${base}/${path}`;
}

/** A client for Sentry's MCP server, scoped to one org (and project when given). */
export function sentryMcp(
  s: SentryEnv,
  scope: { org: string; project?: string },
): MCPAdapter {
  return new MCPAdapter({
    servers: {
      sentry: {
        url: sentryMcpUrl(scope),
        headers: { Authorization: `Sentry-Bearer ${s.token}` },
      },
    },
    prefixToolNameWithServerName: false,
  });
}
