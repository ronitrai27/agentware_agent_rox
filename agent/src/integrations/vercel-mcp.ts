// Vercel's hosted MCP server (https://mcp.vercel.com): how Rox QUERIES Vercel (projects,
// deployments, build logs, runtime errors and logs). It takes no static token: only OAuth 2.1, and a
// client must identify itself with a Client ID Metadata Document (CIMD), an HTTPS URL that serves the
// client's metadata (Vercel docs, "Vercel MCP"). Rox serves that document at /oauth/vercel-client.json
// on ROX_PUBLIC_URL (the app's public HTTPS address; a tunnel such as ngrok or cloudflared locally).
//
// The MCP SDK's own auth() runs the flow (discovery, PKCE, code exchange, refresh). This file only
// supplies where things are kept: the token set, encrypted, in mcp_oauth (one row per user).
import { MCPAdapter } from "@langchain/mcp-adapters";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthClientProvider,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";

export const VERCEL_MCP_URL = "https://mcp.vercel.com";

/** The path Rox serves its client metadata document at (see src/app/oauth/vercel-client.json). */
export const VERCEL_CLIENT_METADATA_PATH = "/oauth/vercel-client.json";

/** Where Vercel sends the user back after they approve (a loopback http URL is allowed). */
export const VERCEL_CALLBACK_PATH = "/api/connections/vercel/callback";

const trim = (url: string) => url.replace(/\/$/, "");

/** The app's public HTTPS address, which Vercel fetches the client metadata from. */
export function publicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = env.ROX_PUBLIC_URL?.trim();
  return url?.startsWith("https://") ? trim(url) : null;
}

export function vercelOAuthConfig(env: NodeJS.ProcessEnv = process.env) {
  const pub = publicUrl(env);
  const app = trim(env.APP_URL?.trim() || "http://localhost:3000");
  const redirectUris = [
    ...new Set([
      `${app}${VERCEL_CALLBACK_PATH}`,
      ...(pub ? [`${pub}${VERCEL_CALLBACK_PATH}`] : []),
    ]),
  ];
  const metadata: OAuthClientMetadata = {
    client_name: "Rox",
    client_uri: pub ?? app,
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  return {
    /** Null when ROX_PUBLIC_URL is not an https URL: Vercel cannot fetch the document then. */
    clientMetadataUrl: pub ? `${pub}${VERCEL_CLIENT_METADATA_PATH}` : null,
    redirectUrl: `${app}${VERCEL_CALLBACK_PATH}`,
    metadata,
  };
}

/** What a provider needs to keep between requests. The web app and the agent each supply one. */
export type OAuthState = {
  loadTokens(): Promise<StoredOAuthTokens | undefined>;
  saveTokens(tokens: StoredOAuthTokens): Promise<void>;
  loadClient(): Promise<OAuthClientInformationMixed | undefined>;
  saveClient(info: OAuthClientInformationMixed): Promise<void>;
  /** The PKCE verifier of a sign-in in progress (kept in a cookie by the web app). */
  codeVerifier?: string;
  saveCodeVerifier?(verifier: string): void;
  state?: string;
  /** A sign-in is needed: the web app sends the browser there; the agent cannot. */
  onRedirect(url: URL): void | Promise<void>;
};

/** One hosted MCP server's sign-in settings: where it sends the user back, and what Rox is. */
export type OAuthConfig = {
  /** A CIMD URL; null makes the SDK register the client dynamically (DCR) instead. */
  clientMetadataUrl: string | null;
  redirectUrl: string;
  metadata: OAuthClientMetadata;
};

export class RoxOAuthProvider implements OAuthClientProvider {
  readonly clientMetadataUrl?: string;

  constructor(
    private readonly s: OAuthState,
    private readonly config: OAuthConfig = vercelOAuthConfig(),
  ) {
    if (this.config.clientMetadataUrl)
      this.clientMetadataUrl = this.config.clientMetadataUrl;
  }

  get redirectUrl() {
    return this.config.redirectUrl;
  }

  get clientMetadata() {
    return this.config.metadata;
  }

  state() {
    return this.s.state ?? "";
  }

  clientInformation() {
    return this.s.loadClient();
  }

  saveClientInformation(info: OAuthClientInformationMixed) {
    return this.s.saveClient(info);
  }

  tokens() {
    return this.s.loadTokens();
  }

  saveTokens(tokens: StoredOAuthTokens) {
    return this.s.saveTokens(tokens);
  }

  redirectToAuthorization(url: URL) {
    return this.s.onRedirect(url);
  }

  saveCodeVerifier(verifier: string) {
    this.s.saveCodeVerifier?.(verifier);
  }

  codeVerifier() {
    if (!this.s.codeVerifier) throw new Error("No sign-in is in progress");
    return this.s.codeVerifier;
  }
}

/** A client for Vercel's MCP server, signed in as the user whose tokens `provider` holds. */
export function vercelMcp(provider: OAuthClientProvider): MCPAdapter {
  return new MCPAdapter({
    servers: { vercel: { url: VERCEL_MCP_URL, authProvider: provider } },
    prefixToolNameWithServerName: false,
  });
}

/** The context the token set is encrypted with, so a row copied to another user cannot be read. */
export const vercelSecretContext = (userId: string) => `${userId}:mcp:vercel`;
