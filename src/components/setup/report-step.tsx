"use client";

import Link from "next/link";
import { useState } from "react";
import { chooseReportChannel } from "@/app/(app)/home/actions";
import { Brand } from "./brand";

type ReportApp = "slack" | "telegram";
const APPS: { id: ReportApp; label: string }[] = [
  { id: "slack", label: "Slack" },
  { id: "telegram", label: "Telegram" },
];

/**
 * Where Rox sends run reports and merge approval requests. Saved as user_setup.report_to through
 * the same action as Settings > Workflow, so only a connected app is accepted. In Quick Judge Mode
 * nothing is saved: the step only explains that a live account is needed to test it for real.
 */
export function ReportStep({
  isJudge,
  current,
  connected,
  onDone,
}: {
  isJudge: boolean;
  current: ReportApp | null;
  connected: string[];
  onDone: (choice: ReportApp | null) => void;
}) {
  const [choice, setChoice] = useState<ReportApp>(current ?? "slack");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isConnected = connected.includes(choice);
  const name = choice === "slack" ? "Slack" : "Telegram";

  async function save() {
    setSaving(true);
    setError(null);
    const r = await chooseReportChannel(choice);
    setSaving(false);
    if (r.ok) onDone(choice);
    else setError(r.error);
  }

  if (isJudge)
    return (
      <div className="space-y-3">
        <p className="text-[14px] leading-relaxed text-ink-soft">
          In a live account Rox sends run reports and merge approval requests to
          Slack (the default) or Telegram, and you can talk to Rox from there.
          This step is a demo here: switch to live mode to connect a real
          workspace and test it.
        </p>
        <div className="flex gap-2 opacity-60">
          {APPS.map((a) => (
            <span
              key={a.id}
              className="flex items-center gap-2 rounded-md border border-ink/20 px-3 py-2 text-[13px]"
            >
              <Brand id={a.id} size={18} />
              {a.label}
              {a.id === "slack" && (
                <span className="text-ink-muted">(default)</span>
              )}
            </span>
          ))}
        </div>
        <button
          type="button"
          onClick={() => onDone(null)}
          className="focusable rounded-md bg-ink px-4 py-2 text-[13px] font-medium text-paper"
        >
          Continue
        </button>
      </div>
    );

  return (
    <div className="space-y-3">
      <p className="text-[14px] leading-relaxed text-ink-soft">
        Where Rox sends run reports and asks you to approve a merge. You can
        also talk to Rox from there.
      </p>
      <fieldset className="flex gap-2">
        <legend className="sr-only">Reporting platform</legend>
        {APPS.map((a) => (
          <label
            key={a.id}
            className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-[13px] ${
              choice === a.id ? "border-ink bg-ink/5" : "border-ink/20"
            }`}
          >
            <input
              type="radio"
              name="report-app"
              value={a.id}
              checked={choice === a.id}
              onChange={() => {
                setChoice(a.id);
                setError(null);
              }}
              className="sr-only"
            />
            <Brand id={a.id} size={18} />
            {a.label}
            {a.id === "slack" && (
              <span className="text-ink-muted">(default)</span>
            )}
            {!connected.includes(a.id) && (
              <span className="text-ink-muted">· not connected</span>
            )}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        {isConnected ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className="focusable rounded-md bg-ink px-4 py-2 text-[13px] font-medium text-paper disabled:opacity-60"
          >
            {saving ? "Saving…" : `Report to ${name}`}
          </button>
        ) : (
          <Link
            href="/home/connections"
            className="focusable rounded-md bg-ink px-4 py-2 text-[13px] font-medium text-paper"
          >
            Connect {name}
          </Link>
        )}
        <button
          type="button"
          onClick={() => onDone(null)}
          className="focusable text-[13px] text-ink-soft underline decoration-ink/25 underline-offset-[3px] hover:decoration-ink"
        >
          Skip for now
        </button>
      </div>
      {error && <p className="text-[13px] text-destructive">{error}</p>}
    </div>
  );
}
