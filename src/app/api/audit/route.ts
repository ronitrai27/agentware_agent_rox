import { NextResponse } from "next/server";
import { listAuditEntries } from "@/lib/audit";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  try {
    return NextResponse.json(await listAuditEntries(session.uid));
  } catch {
    return NextResponse.json({ error: "database" }, { status: 503 });
  }
}
