// Grafana Cloud's hosted MCP server (https://mcp.grafana.com/mcp): how Rox QUERIES Grafana
// (dashboards, Prometheus metrics, Loki logs, alert rules, incidents). Streamable HTTP, OAuth 2.1 with
// PKCE. Its authorization server supports dynamic client registration, so unlike Vercel no public
// HTTPS address is needed: a loopback redirect works locally.
//
// Rox asks only for the read scopes (grafana:read grafana:query), never grafana:write, and on top of
// that keeps its own read-only tool allowlist (guardrails/mcp-tools.ts).
import { MCPAdapter } from "@langchain/mcp-adapters";
import type { OAuthClientProvider } from "@modelcontextprotocol/client";
import type { OAuthConfig } from "./vercel-mcp";

export const GRAFANA_MCP_URL =
  process.env.GRAFANA_MCP_URL?.trim() || "https://mcp.grafana.com/mcp";

/** Read scopes only. The server also offers grafana:write; Rox never asks for it. */
export const GRAFANA_SCOPES = "grafana:read grafana:query";

export const GRAFANA_CALLBACK_PATH = "/api/connections/grafana/callback";

const trim = (url: string) => url.replace(/\/$/, "");

export function grafanaOAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): OAuthConfig {
  const app = trim(env.APP_URL?.trim() || "http://localhost:3000");
  const redirectUrl = `${app}${GRAFANA_CALLBACK_PATH}`;
  return {
    clientMetadataUrl: null, // dynamic client registration
    redirectUrl,
    metadata: {
      client_name: "Rox",
      client_uri: app,
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: GRAFANA_SCOPES,
    },
  };
}

/** A client for Grafana's MCP server, signed in as the user whose tokens `provider` holds. */
export function grafanaMcp(provider: OAuthClientProvider): MCPAdapter {
  return new MCPAdapter({
    servers: { grafana: { url: GRAFANA_MCP_URL, authProvider: provider } },
    prefixToolNameWithServerName: false,
  });
}

/** The context the token set is encrypted with, so a row copied to another user cannot be read. */
export const grafanaSecretContext = (userId: string) => `${userId}:mcp:grafana`;
