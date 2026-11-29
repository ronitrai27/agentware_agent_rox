import { BusyError, NotFoundError } from "@agent/rox";
import { NextResponse } from "next/server";
import { isUuid, rox } from "@/lib/rox";
import { getSession } from "@/lib/session";

/** Rewinds a chat to just before a turn so the user can edit and resend it. */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { id } = await context.params;
  if (!isUuid(id))
    return NextResponse.json({ error: "not_found" }, { status: 404 });

  const body = (await request.json().catch(() => null)) as {
    turnId?: unknown;
  } | null;
  const turnId = typeof body?.turnId === "string" ? body.turnId : "";
  if (!isUuid(turnId))
    return NextResponse.json({ error: "bad_turn" }, { status: 400 });

  try {
    const rewound = await rox().rewind(session.uid, id, turnId);
    return NextResponse.json(rewound);
  } catch (error) {
    const status =
      error instanceof BusyError
        ? 409
        : error instanceof NotFoundError
          ? 404
          : 503;
    if (status === 503) console.error("[chat/rewind]", error);
    return NextResponse.json({ error: "rewind_failed" }, { status });
  }
}
