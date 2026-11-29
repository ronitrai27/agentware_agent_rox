// Starts "Connect Vercel": the MCP SDK discovers Vercel's authorization server, makes a PKCE pair and
// returns the URL to send the browser to. The state and verifier wait in an httpOnly cookie.
import { randomBytes } from "node:crypto";
import { VERCEL_MCP_URL } from "@agent/integrations/vercel-mcp";
import { auth } from "@modelcontextprotocol/client";
import { NextResponse } from "next/server";
import { appUrl, getSession } from "@/lib/session";
import {
  type PendingSignIn,
  signInProvider,
  vercelReady,
} from "@/lib/vercel-connection";
import { PENDING_COOKIE, PENDING_PATH } from "../cookie";

export const dynamic = "force-dynamic";

const back = (query: string) =>
  NextResponse.redirect(appUrl(`/home/connections?${query}`));

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.redirect(appUrl("/auth"));
  const ready = vercelReady();
  if (!ready.ready)
    return back(`vercel=error&reason=${encodeURIComponent(ready.error ?? "")}`);

  const pending: PendingSignIn = { state: randomBytes(16).toString("hex") };
  const redirect: { url: URL | null } = { url: null };
  try {
    await auth(signInProvider(session.uid, pending, redirect), {
      serverUrl: VERCEL_MCP_URL,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return back(
      `vercel=error&reason=${encodeURIComponent(reason.slice(0, 200))}`,
    );
  }
  if (!redirect.url) return back("vercel=error&reason=no_authorization_url");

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
