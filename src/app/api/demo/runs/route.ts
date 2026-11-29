// Quick Judge Mode: start a demo pipeline run on the bundled demo app (POST), or read this judge's
// latest demo runs (GET). Judge sessions only.
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { NextResponse } from "next/server";
import {
  DemoBusyError,
  demoRunStates,
  isDemoRunId,
  startDemoRun,
} from "@/lib/demo-runs";
import { getSession } from "@/lib/session";
import { recordAudit } from "@/lib/users";

export const dynamic = "force-dynamic";

const judgeOnly = () =>
  NextResponse.json(
    { error: "Demo runs are for Quick Judge Mode." },
    { status: 403 },
  );

export async function GET() {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  if (session.mode !== "demo") return judgeOnly();
  try {
    return NextResponse.json({ runs: await demoRunStates(session.uid) });
  } catch {
    return NextResponse.json({ error: "database" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "signed_out" }, { status: 401 });
  if (session.mode !== "demo") return judgeOnly();
  const body = (await request.json().catch(() => null)) as {
    id?: unknown;
  } | null;
  const id = typeof body?.id === "string" ? body.id : "";
  if (!isDemoRunId(id))
    return NextResponse.json({ error: "No such demo run." }, { status: 400 });
  try {
    const { runId } = await startDemoRun(session.uid, id);
    await recordAudit({
      userId: session.uid,
      actor: `user:${session.uid}`,
      type: "demo.run_started",
      verdict: "INFO",
      data: { scenario: id, runId },
    }).catch(() => {});
    return NextResponse.json({ runId }, { status: 202 });
  } catch (error) {
    if (error instanceof DemoBusyError)
      return NextResponse.json(
        { error: error.message, runId: error.runId },
        { status: 409 },
      );
    if (error instanceof WorkflowExecutionAlreadyStartedError)
      return NextResponse.json(
        { error: "This demo run is already starting." },
        { status: 409 },
      );
    console.error(
      `[demo] could not start ${id}: ${error instanceof Error ? error.message : error}`,
    );
    return NextResponse.json(
      {
        error:
          "The pipeline is not reachable. Start Temporal (pnpm temporal:dev) and the worker (pnpm temporal:worker).",
      },
      { status: 503 },
    );
  }
}
