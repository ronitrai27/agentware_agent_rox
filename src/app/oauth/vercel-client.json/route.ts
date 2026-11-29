// Rox's OAuth Client ID Metadata Document for Vercel's MCP server (CIMD). Vercel fetches this URL,
// which is also Rox's client_id, to learn Rox's name and where it may send the user back.
// Public on purpose: it holds no secret.
import { vercelOAuthConfig } from "@agent/integrations/vercel-mcp";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  const { clientMetadataUrl, metadata } = vercelOAuthConfig();
  if (!clientMetadataUrl)
    return NextResponse.json(
      { error: "ROX_PUBLIC_URL is not set to an https address" },
      { status: 404 },
    );
  return NextResponse.json(
    { client_id: clientMetadataUrl, ...metadata },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
