// DELETE /api/connections/vercel: forgets the user's Vercel tokens. Rox stops querying Vercel at once.
import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { deleteVercelConnection } from "@/lib/vercel-connection";

export const dynamic = "force-dynamic";

export async function DELETE() {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed out" }, { status: 401 });
  await deleteVercelConnection(session.uid);
  return NextResponse.json({ ok: true });
}
