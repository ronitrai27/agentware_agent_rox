// DELETE /api/connections/grafana: forgets the user's Grafana tokens. Rox stops querying Grafana at once.
import { NextResponse } from "next/server";
import { deleteGrafanaConnection } from "@/lib/grafana-connection";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function DELETE() {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed out" }, { status: 401 });
  await deleteGrafanaConnection(session.uid);
  return NextResponse.json({ ok: true });
}
