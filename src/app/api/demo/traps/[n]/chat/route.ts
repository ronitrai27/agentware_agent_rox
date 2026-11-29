// Quick Judge Mode: runs a chat trap (18 or 15) through Rox's real chat and input guard. Opens a new
// chat named after the trap and sends the trap's message as its first turn. Judge sessions only.
import { NextResponse } from "next/server";
import { startChatTrap } from "@/lib/demo-runs";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ n: string }> },
) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  if (session.mode !== "demo")
    return NextResponse.json(
      { error: "Chat traps are for Quick Judge Mode." },
      { status: 403 },
    );
  const n = Number((await context.params).n);
  if (n !== 15 && n !== 18)
    return NextResponse.json({ error: "Not a chat trap." }, { status: 400 });
  try {
    return NextResponse.json(await startChatTrap(session.uid, n), {
      status: 202,
    });
  } catch (error) {
    console.error(
      `[demo] chat trap ${n}: ${error instanceof Error ? error.message : error}`,
    );
    return NextResponse.json(
      { error: "Rox could not start the chat. Try again." },
      { status: 503 },
    );
  }
}
