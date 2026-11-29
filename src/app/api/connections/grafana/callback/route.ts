// Grafana sends the browser back here after the user approves. The state must match this browser's
// cookie; then the MCP SDK exchanges the code (with the PKCE verifier) and the tokens are stored encrypted.
import { timingSafeEqual } from "node:crypto";
import { GRAFANA_MCP_URL } from "@agent/integrations/grafana-mcp";
import { auth } from "@modelcontextprotocol/client";
import { NextResponse } from "next/server";
import { grafanaSignInProvider } from "@/lib/grafana-connection";
import { appUrl, getSession } from "@/lib/session";
import { recordAudit } from "@/lib/users";
import { PENDING_COOKIE, PENDING_PATH, readPending } from "../cookie";

export const dynamic = "force-dynamic";

function done(query: string) {
  const response = NextResponse.redirect(appUrl(`/home/connections?${query}`));
  response.cookies.delete({ name: PENDING_COOKIE, path: PENDING_PATH });
  return response;
}

const same = (a: string, b: string) => {
  const l = Buffer.from(a);
  const r = Buffer.from(b);
  return l.length === r.length && timingSafeEqual(l, r);
};

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.redirect(appUrl("/auth"));
  const params = new URL(request.url).searchParams;
  if (params.get("error"))
    return done(
      `grafana=error&reason=${encodeURIComponent(params.get("error") ?? "denied")}`,
    );

  const code = params.get("code");
  const state = params.get("state");
  const pending = readPending(request);
  if (!code || !state || !pending?.verifier || !same(state, pending.state))
    return done("grafana=error&reason=state");

  try {
    const result = await auth(grafanaSignInProvider(session.uid, pending), {
      serverUrl: GRAFANA_MCP_URL,
      authorizationCode: code,
      iss: params.get("iss") ?? undefined,
    });
    if (result !== "AUTHORIZED")
      return done("grafana=error&reason=not_authorized");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return done(
      `grafana=error&reason=${encodeURIComponent(reason.slice(0, 200))}`,
    );
  }
  await recordAudit({
    userId: session.uid,
    actor: `user:${session.uid}`,
    type: "grafana.connected",
    verdict: "INFO",
  });
  return done("grafana=connected");
}
