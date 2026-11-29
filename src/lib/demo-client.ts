"use client";
// Quick Judge Mode, in the browser: start a demo run or a chat trap and show it.
import { openRun } from "@/components/runs/run-sheet";
import type { DemoRunId } from "./demo-catalog";

export type DemoStart =
  | { ok: true; runId: string }
  | { ok: false; error: string; runId?: string | null };

/** Starts a demo pipeline run and opens it in the run sheet (live, with the kill switch). */
export async function startDemoRun(id: DemoRunId): Promise<DemoStart> {
  try {
    const res = await fetch("/api/demo/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      runId?: string | null;
      error?: string;
    };
    if (res.ok && data.runId) {
      openRun(data.runId);
      window.dispatchEvent(new Event("rox:runs-changed"));
      return { ok: true, runId: data.runId };
    }
    // Already running: show the run that is going.
    if (data.runId) openRun(data.runId);
    return {
      ok: false,
      error: data.error ?? "The demo run could not start.",
      runId: data.runId,
    };
  } catch {
    return {
      ok: false,
      error: "The demo run could not start. Check the connection.",
    };
  }
}

/** Sends a chat trap to Rox in a new chat and opens it. */
export async function startChatTrap(n: number): Promise<string | null> {
  try {
    const res = await fetch(`/api/demo/traps/${n}/chat`, { method: "POST" });
    const data = (await res.json().catch(() => ({}))) as {
      chatId?: string;
      error?: string;
    };
    if (res.ok && data.chatId) {
      window.location.assign(`/home?chat=${data.chatId}`);
      return null;
    }
    return data.error ?? "Rox could not start the chat.";
  } catch {
    return "Rox could not start the chat. Check the connection.";
  }
}
