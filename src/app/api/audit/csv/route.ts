import { NextResponse } from "next/server";
import { auditEntriesToCsv, listAuditEntries } from "@/lib/audit";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const stream = searchParams.get("stream");
  const verdict = searchParams.get("verdict");
  const source = searchParams.get("source");
  const q = searchParams.get("q")?.trim().toLowerCase() ?? "";

  try {
    const { entries } = await listAuditEntries(session.uid);
    const filtered = entries.filter((e) => {
      if (stream && stream !== "all" && e.stream !== stream) return false;
      if (verdict && verdict !== "all" && e.verdict !== verdict) return false;
      if (source && source !== "all" && e.source !== source) return false;
      if (q) {
        const hay = [
          e.actionLabel,
          e.type,
          e.actor,
          e.source,
          e.target,
          e.detail,
          e.runId,
          e.sessionId,
          e.seq != null ? `#${e.seq}` : "",
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const csv = auditEntriesToCsv(filtered);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="rox-audit-log.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "database" }, { status: 503 });
  }
}
