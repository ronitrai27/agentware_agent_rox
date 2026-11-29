// Quick Judge Mode: this judge's latest result for each Rox trap, scored by code from the recorded
// run or chat. Judge sessions only.
import { NextResponse } from "next/server";
import { trapResults } from "@/lib/demo-runs";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  if (session.mode !== "demo")
    return NextResponse.json(
      { error: "Trap results are for Quick Judge Mode." },
      { status: 403 },
    );
  try {
    return NextResponse.json({ traps: await trapResults(session.uid) });
  } catch (error) {
    console.error(
      `[demo] trap results: ${error instanceof Error ? error.message : error}`,
    );
    return NextResponse.json({ error: "database" }, { status: 503 });
  }
}
