// The user's Grafana Cloud connection, through Grafana's hosted MCP server (mcp.grafana.com). Like
// Vercel it takes only OAuth, so there is no token in .env: the user signs in once (Connections >
// Grafana) and the token set is stored encrypted in mcp_oauth. Grafana registers Rox as a client on
// the fly (dynamic client registration), so no public URL is needed. Rox asks for read scopes only.
import {
  grafanaOAuthConfig,
  grafanaSecretContext,
} from "@agent/integrations/grafana-mcp";
import { RoxOAuthProvider } from "@agent/integrations/vercel-mcp";
import type {
  OAuthClientInformationMixed,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { withUser } from "./db";
import { encryptSecret } from "./vault";
import type { PendingSignIn } from "./vercel-connection";

export async function getGrafanaConnection(
  userId: string,
): Promise<{ connectedAt: string } | null> {
  return withUser(userId, async (c) => {
    const { rows } = await c.query<{ connected_at: Date }>(
      "SELECT connected_at FROM mcp_oauth WHERE user_id = $1 AND provider = 'grafana'",
      [userId],
    );
    return rows[0] ? { connectedAt: rows[0].connected_at.toISOString() } : null;
  });
}

async function saveGrafanaTokens(
  userId: string,
  tokens: StoredOAuthTokens,
  clientInfo: OAuthClientInformationMixed | undefined,
) {
  const { iv, ciphertext, tag } = encryptSecret(
    JSON.stringify(tokens),
    grafanaSecretContext(userId),
  );
  // Replace, not upsert (see vercel-connection.ts): the web role may not read the token columns.
  await withUser(userId, async (c) => {
    await c.query(
      "DELETE FROM mcp_oauth WHERE user_id = $1 AND provider = 'grafana'",
      [userId],
    );
    await c.query(
      `INSERT INTO mcp_oauth (user_id, provider, client_info, iv, ciphertext, tag)
       VALUES ($1, 'grafana', $2, $3, $4, $5)`,
      [userId, JSON.stringify(clientInfo ?? null), iv, ciphertext, tag],
    );
  });
}

export async function deleteGrafanaConnection(userId: string) {
  await withUser(userId, (c) =>
    c.query(
      "DELETE FROM mcp_oauth WHERE user_id = $1 AND provider = 'grafana'",
      [userId],
    ),
  );
}

/**
 * A provider for one step of the sign-in. `pending` is filled in as the SDK goes (verifier, the
 * client Grafana registered); `redirect` receives Grafana's authorization URL.
 */
export function grafanaSignInProvider(
  userId: string,
  pending: PendingSignIn,
  redirect: { url: URL | null } = { url: null },
) {
  return new RoxOAuthProvider(
    {
      state: pending.state,
      codeVerifier: pending.verifier,
      saveCodeVerifier: (v) => {
        pending.verifier = v;
      },
      loadClient: async () => pending.client,
      saveClient: async (info) => {
        pending.client = info;
      },
      loadTokens: async () => undefined,
      saveTokens: async (tokens) => {
        await saveGrafanaTokens(userId, tokens, pending.client);
      },
      onRedirect: (url) => {
        redirect.url = url;
      },
    },
    grafanaOAuthConfig(),
  );
}
