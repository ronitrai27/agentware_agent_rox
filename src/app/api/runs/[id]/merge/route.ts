// The run sheet's Approve and Reject: answers a run that waits to merge its fix (Merge PR is on).
// GET says whether it is waiting, and for which pull request.
import { NextResponse } from "next/server";
import { decideMerge, pendingMerge } from "@/lib/merge-approval";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { id } = await context.params;
  return NextResponse.json({
    pending: await pendingMerge(session.uid, id).catch(() => null),
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const { id } = await context.params;
  const body = (await request.json().catch(() => null)) as {
    approve?: unknown;
  } | null;
  if (typeof body?.approve !== "boolean")
    return NextResponse.json(
      { error: "approve must be true or false" },
      { status: 400 },
    );
  const result = await decideMerge({
    userId: session.uid,
    runId: id,
    approve: body.approve,
    via: "the run sheet",
    by: session.name ?? session.login,
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
