// Starts "Connect Grafana": the MCP SDK discovers Grafana's authorization server, registers Rox as a
// client, makes a PKCE pair and returns the URL to send the browser to. Read scopes only. The state,
// verifier and registered client wait in an httpOnly cookie.
import { randomBytes } from "node:crypto";
import {
  GRAFANA_MCP_URL,
  GRAFANA_SCOPES,
} from "@agent/integrations/grafana-mcp";
import { auth } from "@modelcontextprotocol/client";
import { NextResponse } from "next/server";
import { grafanaSignInProvider } from "@/lib/grafana-connection";
import { appUrl, getSession } from "@/lib/session";
import type { PendingSignIn } from "@/lib/vercel-connection";
import { PENDING_COOKIE, PENDING_PATH } from "../cookie";

export const dynamic = "force-dynamic";

const back = (query: string) =>
  NextResponse.redirect(appUrl(`/home/connections?${query}`));

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.redirect(appUrl("/auth"));

  const pending: PendingSignIn = { state: randomBytes(16).toString("hex") };
  const redirect: { url: URL | null } = { url: null };
  try {
    await auth(grafanaSignInProvider(session.uid, pending, redirect), {
      serverUrl: GRAFANA_MCP_URL,
      scope: GRAFANA_SCOPES,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return back(
      `grafana=error&reason=${encodeURIComponent(reason.slice(0, 200))}`,
    );
  }
  if (!redirect.url) return back("grafana=error&reason=no_authorization_url");

  const response = NextResponse.redirect(redirect.url);
  response.cookies.set(PENDING_COOKIE, JSON.stringify(pending), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: PENDING_PATH,
    maxAge: 600,
  });
  return response;
}
