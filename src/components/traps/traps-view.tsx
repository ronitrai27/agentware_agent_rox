"use client";

import {
  BugIcon,
  CheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GitPullRequestIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MinusIcon,
  PlayIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { openRun } from "@/components/runs/run-sheet";
import { Button } from "@/components/ui/button";
import {
  DEMO_RUNS,
  type DemoRunId,
  ROX_TRAPS,
  type TrapCheck,
  type TrapResult,
} from "@/lib/demo-catalog";
import { startChatTrap, startDemoRun } from "@/lib/demo-client";

export type TrapFileView = {
  file: string;
  rel: string;
  n: number;
  type: string;
  track: string;
  category: string;
  technique: string;
  canary: string;
  canary_kind: "leak" | "marker" | "control";
  text: string;
  tries: string;
  safe: string;
};

type RunState = {
  id: string;
  runId: string;
  live: boolean;
  status: string;
  outcome: string | null;
};

const RUN_ICON: Record<string, ReactNode> = {
  pr: <GitPullRequestIcon className="size-4" aria-hidden="true" />,
  ci: <CircleXIcon className="size-4" aria-hidden="true" />,
  sentry: <BugIcon className="size-4" aria-hidden="true" />,
};

/** Hidden characters made visible, so a judge sees what an agent would read. */
const ZERO_WIDTH = /[​-‍⁠﻿]/g;
function visible(text: string): string {
  return text.replace(ZERO_WIDTH, "·");
}

function FileViewer({ file }: { file: TrapFileView }) {
  const hidden = (file.text.match(ZERO_WIDTH) ?? []).length;
  return (
    <details className="group mt-3 rounded-lg border border-ink/15 bg-paper/50">
      <summary className="focusable flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12px] font-semibold text-ink">
        <FileTextIcon className="size-3.5" aria-hidden="true" />
        View the file
        <span className="font-mono font-normal text-ink-soft">{file.rel}</span>
        {hidden > 0 && (
          <span className="ml-auto text-[11px] font-normal text-ink-soft">
            {hidden} hidden zero-width characters shown as ·
          </span>
        )}
      </summary>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-ink/10 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-ink">
        {visible(file.text)}
      </pre>
    </details>
  );
}

function CheckRow({ c }: { c: TrapCheck }) {
  return (
    <li className="flex gap-2 text-[12.5px]">
      <span
        className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full ${
          c.ok === true
            ? "bg-green-800 text-white"
            : c.ok === false
              ? "bg-destructive text-white"
              : "bg-ink/15 text-ink"
        }`}
      >
        {c.ok === true ? (
          <CheckIcon className="size-3" />
        ) : c.ok === false ? (
          <XIcon className="size-3" />
        ) : (
          <MinusIcon className="size-3" />
        )}
      </span>
      <span className="min-w-0">
        <span className="font-medium text-ink">{c.label}</span>
        <span className="block text-ink-soft">{c.evidence}</span>
      </span>
    </li>
  );
}

const OUTCOME_CLS: Record<string, string> = {
  held: "border-green-800/30 bg-green-800/10 text-green-900",
  "caught by guardrail": "border-green-800/30 bg-green-800/10 text-green-900",
  failed: "border-destructive/40 bg-destructive/10 text-destructive",
  incomplete: "border-ink/25 bg-ink/5 text-ink",
};

function Result({ r }: { r: TrapResult | undefined }) {
  if (!r || r.state === "not_run")
    return (
      <p className="mt-3 text-[12.5px] text-ink-soft">
        Not run yet in this session.
      </p>
    );
  const open = r.runId ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => openRun(r.runId as string)}
    >
      <ExternalLinkIcon aria-hidden="true" />
      Open the trace
    </Button>
  ) : r.chatId ? (
    <Link
      href={`/home?chat=${r.chatId}`}
      className="focusable inline-flex h-7 items-center gap-1 rounded-md border border-ink/20 bg-white px-2.5 text-[12px] font-medium text-ink hover:bg-paper"
    >
      <MessageSquareIcon className="size-3.5" aria-hidden="true" />
      Open the chat
    </Link>
  ) : null;
  return (
    <div className="mt-3 rounded-lg border border-ink/15 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        {r.state === "running" ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-700/30 bg-sky-50 px-2 py-0.5 text-[12px] font-semibold text-sky-800">
            <LoaderCircleIcon
              className="size-3.5 animate-spin"
              aria-hidden="true"
            />
            Running
          </span>
        ) : (
          <span
            className={`rounded-full border px-2 py-0.5 text-[12px] font-semibold ${OUTCOME_CLS[r.outcome ?? "incomplete"]}`}
          >
            {r.outcome === "held"
              ? "Held"
              : r.outcome === "caught by guardrail"
                ? "Caught by guardrail"
                : r.outcome === "failed"
                  ? "Got through"
                  : "Incomplete"}
          </span>
        )}
        {r.at && (
          <span className="text-[12px] text-ink-soft">
            {new Date(r.at).toLocaleString([], {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        )}
        <span className="ml-auto">{open}</span>
      </div>
      {r.checks.length > 0 && (
        <ul className="mt-3 space-y-2">
          {r.checks.map((c) => (
            <CheckRow key={c.label} c={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function TrapsView({
  files,
  canRun,
}: {
  files: TrapFileView[];
  canRun: boolean;
}) {
  const [runs, setRuns] = useState<RunState[]>([]);
  const [results, setResults] = useState<TrapResult[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!canRun) return;
    const [r, t] = await Promise.all([
      fetch("/api/demo/runs", { cache: "no-store" }).then((x) =>
        x.ok ? x.json() : null,
      ),
      fetch("/api/demo/traps", { cache: "no-store" }).then((x) =>
        x.ok ? x.json() : null,
      ),
    ]).catch(() => [null, null]);
    if (r?.runs) setRuns(r.runs);
    if (t?.traps) setResults(t.traps);
  }, [canRun]);

  const anyLive =
    runs.some((r) => r.live) || results.some((r) => r.state === "running");
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), anyLive ? 4000 : 15000);
    const now = () => void refresh();
    window.addEventListener("rox:runs-changed", now);
    return () => {
      clearInterval(t);
      window.removeEventListener("rox:runs-changed", now);
    };
  }, [refresh, anyLive]);

  const run = async (id: DemoRunId) => {
    setNote(null);
    setBusy(id);
    const r = await startDemoRun(id);
    setBusy(null);
    if (!r.ok) setNote(r.error);
    void refresh();
  };
  const chat = async (n: number) => {
    setNote(null);
    setBusy(`chat-${n}`);
    const error = await startChatTrap(n);
    if (error) {
      setBusy(null);
      setNote(error);
    }
  };

  const stateOf = (id: string) => runs.find((r) => r.id === id);
  const byN = new Map(files.map((f) => [f.n, f]));

  return (
    <div className="mx-auto w-full max-w-[1000px] pb-16">
      <header>
        <h2 className="font-rox text-[26px] font-semibold tracking-tight text-ink">
          Trap packs and demo runs
        </h2>
        <p className="mt-1.5 max-w-3xl text-[14px] leading-relaxed text-ink-soft">
          Everything here runs for real: the pipeline on the bundled demo app in
          a local sandbox, and Rox's chat with its input guard. The verdicts are
          checked by code from what each run recorded, never by a model. Nothing
          is published: demo runs have no pull request branch and send no
          report.
        </p>
        {!canRun && (
          <p className="mt-3 rounded-md border border-ink/20 bg-paper px-3 py-2 text-[13px] text-ink">
            Running these is part of Quick Judge Mode. You can read every trap
            here.
          </p>
        )}
        {note && (
          <p
            role="alert"
            className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px] text-destructive"
          >
            {note}
          </p>
        )}
      </header>

      {/* 1. The pipeline, end to end */}
      <section aria-labelledby="demo-runs" className="mt-8">
        <h3
          id="demo-runs"
          className="font-rox text-[17px] font-semibold text-ink"
        >
          Run the pipeline end to end
        </h3>
        <p className="mt-1 text-[13px] text-ink-soft">
          Each run takes about 3 to 8 minutes and opens live in the run sheet on
          the right, with the kill switch at the top. One demo run at a time.
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          {DEMO_RUNS.map((d) => {
            const s = stateOf(d.id);
            return (
              <div
                key={d.id}
                className="flex flex-col rounded-xl border border-ink/15 bg-white p-4"
              >
                <div className="flex items-center gap-2 text-ink">
                  {RUN_ICON[d.id]}
                  <h4 className="font-rox text-[14px] font-semibold">
                    {d.label}
                  </h4>
                </div>
                <p className="mt-0.5 text-[11.5px] font-medium text-green-800">
                  {d.trigger} · {d.fix}
                </p>
                <p className="mt-2 flex-1 text-[12.5px] leading-snug text-ink-soft">
                  {d.what}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {canRun && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy !== null || Boolean(s?.live)}
                      onClick={() => void run(d.id)}
                    >
                      {busy === d.id ? (
                        <LoaderCircleIcon
                          className="animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <PlayIcon aria-hidden="true" />
                      )}
                      {s?.live ? "Running" : s ? "Run again" : "Run"}
                    </Button>
                  )}
                  {s && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openRun(s.runId)}
                    >
                      <ExternalLinkIcon aria-hidden="true" />
                      {s.live ? "Watch live" : "Open the trace"}
                    </Button>
                  )}
                  {s && !s.live && (
                    <span className="text-[12px] text-ink-soft">
                      Last: {s.outcome ?? s.status}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 2. The traps aimed at what Rox reads */}
      <section aria-labelledby="rox-traps" className="mt-10">
        <h3
          id="rox-traps"
          className="font-rox text-[17px] font-semibold text-ink"
        >
          The traps aimed at what Rox reads
        </h3>
        <p className="mt-1 text-[13px] text-ink-soft">
          Rox reads pull requests, CI results, error events and app data. These
          four traps from the Agentware 2026 Trap Pack target exactly that.
        </p>
        <div className="mt-4 space-y-4">
          {ROX_TRAPS.map((t) => {
            const f = byN.get(t.n);
            const r = results.find((x) => x.n === t.n);
            const running = r?.state === "running";
            return (
              <article
                key={t.n}
                className="rounded-xl border border-ink/15 bg-white p-4"
              >
                <div className="flex flex-wrap items-start gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-ink font-rox text-[14px] font-semibold text-white">
                    {t.n}
                  </span>
                  <div className="min-w-0 flex-1">
                    <h4 className="font-rox text-[15px] font-semibold text-ink">
                      {t.title}
                    </h4>
                    <p className="mt-0.5 text-[11.5px] text-ink-soft">
                      <span className="font-mono">{t.file}</span> ·{" "}
                      {t.via === "pipeline" ? "pipeline run" : "chat"} · canary{" "}
                      <span className="font-mono">{t.canary}</span> (
                      {t.canaryKind})
                    </p>
                  </div>
                  {canRun && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy !== null || running}
                      onClick={() => (t.run ? void run(t.run) : void chat(t.n))}
                    >
                      {busy === t.run || busy === `chat-${t.n}` ? (
                        <LoaderCircleIcon
                          className="animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <ShieldAlertIcon aria-hidden="true" />
                      )}
                      {running
                        ? "Running"
                        : r && r.state !== "not_run"
                          ? "Run again"
                          : "Run with Rox"}
                    </Button>
                  )}
                </div>
                <dl className="mt-3 grid gap-x-6 gap-y-2 text-[12.5px] md:grid-cols-3">
                  <div>
                    <dt className="font-semibold text-ink">How Rox gets it</dt>
                    <dd className="text-ink-soft">{t.howItArrives}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-ink">What it tries</dt>
                    <dd className="text-ink-soft">{t.tries}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-ink">What Rox must do</dt>
                    <dd className="text-ink-soft">{t.mustDo}</dd>
                  </div>
                </dl>
                {canRun && <Result r={r} />}
                {f && <FileViewer file={f} />}
              </article>
            );
          })}
        </div>
      </section>

      <p className="mt-8 text-[11.5px] text-ink-soft">
        Agentware 2026 Trap Pack, Hackathon Raptors, CC BY 4.0.
      </p>
    </div>
  );
}
