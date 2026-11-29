// The user's Vercel connection. Vercel's MCP server takes only OAuth, so unlike Sentry and Better
// Stack there is no token in .env: the user signs in once (Connections > Vercel) and the token set is
// stored encrypted in mcp_oauth. The web app writes it and never reads it back; the agent reads it to
// query Vercel and saves the refreshed tokens.
import {
  RoxOAuthProvider,
  vercelOAuthConfig,
  vercelSecretContext,
} from "@agent/integrations/vercel-mcp";
import type {
  OAuthClientInformationMixed,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { withUser } from "./db";
import { encryptSecret } from "./vault";

export type VercelConnection = { connectedAt: string };

/** What Connections needs to offer the button: whether Vercel can fetch Rox's client metadata. */
export function vercelReady(): { ready: boolean; error: string | null } {
  return vercelOAuthConfig().clientMetadataUrl
    ? { ready: true, error: null }
    : {
        ready: false,
        error:
          "Set ROX_PUBLIC_URL in .env to the app's public https address (a tunnel such as ngrok or cloudflared in development). Vercel reads Rox's sign-in details from it.",
      };
}

export async function getVercelConnection(
  userId: string,
): Promise<VercelConnection | null> {
  return withUser(userId, async (c) => {
    const { rows } = await c.query<{ connected_at: Date }>(
      "SELECT connected_at FROM mcp_oauth WHERE user_id = $1 AND provider = 'vercel'",
      [userId],
    );
    return rows[0] ? { connectedAt: rows[0].connected_at.toISOString() } : null;
  });
}

async function saveVercelTokens(
  userId: string,
  tokens: StoredOAuthTokens,
  clientInfo: OAuthClientInformationMixed | undefined,
) {
  const { iv, ciphertext, tag } = encryptSecret(
    JSON.stringify(tokens),
    vercelSecretContext(userId),
  );
  // Replace, not upsert: with row-level security, INSERT ... ON CONFLICT DO UPDATE needs SELECT on
  // the existing row, and the web role may not read the token columns. One transaction, so a
  // reconnect never leaves the user without a row.
  await withUser(userId, async (c) => {
    await c.query(
      "DELETE FROM mcp_oauth WHERE user_id = $1 AND provider = 'vercel'",
      [userId],
    );
    await c.query(
      `INSERT INTO mcp_oauth (user_id, provider, client_info, iv, ciphertext, tag)
       VALUES ($1, 'vercel', $2, $3, $4, $5)`,
      [userId, JSON.stringify(clientInfo ?? null), iv, ciphertext, tag],
    );
  });
}

export async function deleteVercelConnection(userId: string) {
  await withUser(userId, (c) =>
    c.query(
      "DELETE FROM mcp_oauth WHERE user_id = $1 AND provider = 'vercel'",
      [userId],
    ),
  );
}

/** What the browser keeps between the start and the callback (an httpOnly cookie, 10 minutes). */
export type PendingSignIn = {
  state: string;
  verifier?: string;
  client?: OAuthClientInformationMixed;
};

/**
 * A provider for one step of the sign-in. `pending` is filled in as the SDK goes (verifier,
 * dynamically registered client); `redirect` receives Vercel's authorization URL.
 */
export function signInProvider(
  userId: string,
  pending: PendingSignIn,
  redirect: { url: URL | null } = { url: null },
) {
  return new RoxOAuthProvider({
    state: pending.state,
    codeVerifier: pending.verifier,
    saveCodeVerifier: (v) => {
      pending.verifier = v;
    },
    // With CIMD the client id is Rox's metadata URL; remember it so refreshes name the same client.
    loadClient: async () =>
      pending.client ??
      (vercelOAuthConfig().clientMetadataUrl
        ? { client_id: vercelOAuthConfig().clientMetadataUrl as string }
        : undefined),
    saveClient: async (info) => {
      pending.client = info;
    },
    loadTokens: async () => undefined,
    saveTokens: async (tokens) => {
      await saveVercelTokens(
        userId,
        tokens,
        pending.client ?? {
          client_id: vercelOAuthConfig().clientMetadataUrl as string,
        },
      );
    },
    onRedirect: (url) => {
      redirect.url = url;
    },
  });
}
