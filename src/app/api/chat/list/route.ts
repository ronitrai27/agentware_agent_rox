import { NextResponse } from "next/server";
import { withUser } from "@/lib/db";
import { getSession } from "@/lib/session";
import { listSessions } from "@/lib/sessions";

/** The signed-in user's chats, newest first, for the sidebar's History. */
export async function GET() {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  try {
    const chats = await listSessions(session.uid, { limit: 50 });
    // Chats started from Slack or Telegram, from the thread they continue (inbound_threads).
    const sources = new Map<string, "slack" | "telegram">();
    const { rows } = await withUser(session.uid, (c) =>
      c.query<{ session_id: string; thread_key: string }>(
        "SELECT session_id, thread_key FROM inbound_threads WHERE user_id = $1",
        [session.uid],
      ),
    );
    for (const r of rows) {
      const p = r.thread_key.split(":")[0];
      if (p === "slack" || p === "telegram") sources.set(r.session_id, p);
    }
    return NextResponse.json(
      {
        // A chat nobody wrote in is not history.
        chats: chats
          .filter((c) => c.eventCount > 0)
          .map((c) => ({
            id: c.id,
            name: c.name,
            updatedAt: c.updatedAt.toISOString(),
            source: sources.get(c.id) ?? null,
          })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ error: "database" }, { status: 503 });
  }
}
