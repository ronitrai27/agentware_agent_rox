-- OAuth connections to hosted MCP servers that take no static token (Vercel: mcp.vercel.com).
-- The web app runs the sign-in and stores the tokens; the agent reads them to query the server and
-- writes them back when it refreshes them. Tokens are AES-256-GCM, bound to "<user id>:mcp:<provider>".

CREATE TABLE mcp_oauth (
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider      text NOT NULL CHECK (provider IN ('vercel')),
  -- The OAuth client as the server knows it (client_id; with CIMD it is Rox's metadata URL). Not secret.
  client_info   jsonb,
  -- The token set (access_token, refresh_token, expires_in, scope, issuer), encrypted.
  iv            bytea NOT NULL,
  ciphertext    bytea NOT NULL,
  tag           bytea NOT NULL,
  connected_at  timestamptz NOT NULL DEFAULT now(),
  refreshed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider)
);

ALTER TABLE mcp_oauth ENABLE ROW LEVEL SECURITY;

-- Web: writes and removes the tokens, shows whether it is connected. Never reads the tokens back.
GRANT SELECT (user_id, provider, client_info, connected_at, refreshed_at) ON mcp_oauth TO rox_app;
GRANT INSERT, UPDATE, DELETE ON mcp_oauth TO rox_app;
CREATE POLICY mcp_oauth_web ON mcp_oauth
  FOR ALL TO rox_app
  USING (user_id = nullif(current_setting('rox.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('rox.user_id', true), '')::uuid);

-- Agent: reads the tokens of the user it serves and saves refreshed ones.
GRANT SELECT ON mcp_oauth TO rox_agent;
GRANT UPDATE (client_info, iv, ciphertext, tag, refreshed_at) ON mcp_oauth TO rox_agent;
CREATE POLICY mcp_oauth_agent ON mcp_oauth
  FOR ALL TO rox_agent
  USING (user_id = nullif(current_setting('rox.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('rox.user_id', true), '')::uuid);
