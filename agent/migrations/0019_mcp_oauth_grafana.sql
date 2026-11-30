-- Grafana Cloud's hosted MCP server (mcp.grafana.com) signs in with OAuth too, like Vercel.
ALTER TABLE mcp_oauth DROP CONSTRAINT IF EXISTS mcp_oauth_provider_check;
ALTER TABLE mcp_oauth
  ADD CONSTRAINT mcp_oauth_provider_check CHECK (provider IN ('vercel', 'grafana'));
