"use client";

import {
  ActivityIcon,
  ArrowLeftIcon,
  BotIcon,
  BoxIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CoinsIcon,
  CopyIcon,
  CpuIcon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  ListTreeIcon,
  OctagonXIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  ScaleIcon,
  SearchIcon,
  ShieldIcon,
  SparklesIcon,
  TerminalIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Brand, type BrandId } from "@/components/setup/brand";
import { askRox, explainRunPrompt } from "@/lib/ask-rox";
import type { RunEventView, RunView } from "@/lib/runs";

export type SheetApp = {
  id: BrandId;
  name: string;
  connected: boolean;
  detail: string;
  /** Quick Judge Mode: a stand-in, never connected; shown as Demo with no Connect link. */
  demo?: boolean;
};

const WIDTH = 520;
const OPEN_RUN = "rox:open-run";

/** Opens the run sheet on one run, from anywhere on the page (the Runs table's View button). */
export function openRun(id: string) {
  window.dispatchEvent(new CustomEvent<string>(OPEN_RUN, { detail: id }));
}
const POLL_MS = 4000;

// ---------- small helpers ----------

export const money = (usd: number) =>
  usd === 0
    ? "$0.00"
    : usd < 0.01
      ? `$${usd.toFixed(4)}`
      : `$${usd.toFixed(2)}`;

export const tokens = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}k`
      : String(n);

export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return m ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

export const TRIGGERS: Record<string, string> = {
  "github:pr_main": "PR opened against main",
  "github:failed_ci": "Failed GitHub Actions CI",
  "sentry:new_issue": "Sentry new issue",
  "sentry:error_spike": "Sentry error spike",
  "sentry:regression": "Sentry regression",
};

export function invoked(run: RunView) {
  const how =
    run.invokedBy === "webhook"
      ? "Webhook"
      : run.invokedBy === "chat"
        ? "Asked in chat"
        : "Started by hand";
  const what = run.trigger
    ? (TRIGGERS[run.trigger] ?? run.trigger)
    : run.source;
  return `${how} · ${what}`;
}

export const STATUS: Record<RunView["status"], { label: string; cls: string }> =
  {
    running: { label: "Running", cls: "bg-sky-50 text-sky-800 border-sky-200" },
    paused: {
      label: "Paused",
      cls: "bg-amber-50 text-amber-800 border-amber-200",
    },
    succeeded: {
      label: "Finished",
      cls: "bg-green-50 text-green-800 border-green-200",
    },
    failed: { label: "Failed", cls: "bg-red-50 text-red-800 border-red-200" },
    cancelled: {
      label: "Cancelled",
      cls: "bg-neutral-100 text-neutral-700 border-neutral-200",
    },
    aborted: {
      label: "Aborted",
      cls: "bg-neutral-100 text-neutral-700 border-neutral-200",
    },
  };

export const OUTCOME: Record<string, string> = {
  fixed: "Fixed",
  nothing_to_fix: "Nothing to fix",
  gave_up: "Gave up",
  infra: "Stopped: infrastructure",
  unknown: "Diagnosed, cause not known",
};

/** Who did this step: the agent, the decision model, a check or the sandbox. */
function actorOf(e: RunEventView): { label: string; icon: ReactNode } {
  const s = e.step;
  const icon = (n: ReactNode) => n;
  if (
    e.kind.startsWith("decision.") ||
    s === "scan" ||
    s === "route" ||
    s === "assess" ||
    (s === "reproduce" && e.kind === "decision")
  )
    return { label: "Decision model", icon: icon(<ScaleIcon />) };
  if (s === "investigate")
    return { label: "Investigator", icon: <SearchIcon /> };
  if (s === "fix") return { label: "Engineer", icon: <WrenchIcon /> };
  if (s === "judge") return { label: "Judge", icon: <ScaleIcon /> };
  if (s === "verify") return { label: "Verifier", icon: <CheckIcon /> };
  if (s === "publish")
    return {
      label: "Pull request",
      icon: e.kind === "pr.merged" ? <GitMergeIcon /> : <GitPullRequestIcon />,
    };
  if (s.startsWith("hunt"))
    return { label: "Security hunt", icon: <ShieldIcon /> };
  // The pipeline's own steps before the fix agent: code, not a model. Named by what they do.
  if (s === "agent2" || s === "agent") {
    const k = e.kind;
    const label = k.endsWith(".gate")
      ? "Language gate"
      : k.endsWith(".stack")
        ? "Stack detector"
        : k.endsWith(".index")
          ? "Code indexer"
          : k.endsWith(".reach") || k.endsWith(".profile")
            ? "Change analyzer"
            : k.endsWith(".plan")
              ? "Check planner"
              : "Fix agent";
    return { label, icon: <BotIcon /> };
  }
  if (s === "evidence")
    return { label: "Evidence (decision model)", icon: <ScaleIcon /> };
  if (s === "diagnose") return { label: "Diagnoser", icon: <SearchIcon /> };
  if (s === "prepare" || s === "install")
    return { label: "Sandbox", icon: <BoxIcon /> };
  if (e.kind === "run.killed" || e.kind.startsWith("kill."))
    return { label: "Kill switch", icon: <OctagonXIcon /> };
  if (s === "incident")
    return {
      label: e.title.startsWith("Better Stack")
        ? "Better Stack intake"
        : "Sentry intake",
      icon: <ActivityIcon />,
    };
  if (s === "reproduce")
    return { label: "Reproducer", icon: <FlaskConicalIcon /> };
  if (s === "run") return { label: "Run", icon: <ActivityIcon /> };
  if (s === "triage" || s === "report")
    return { label: s[0].toUpperCase() + s.slice(1), icon: <SparklesIcon /> };
  return { label: "Check", icon: <TerminalIcon /> };
}

/** The logo of a model's maker, or null for a model Rox has no logo for. */
function modelLogo(model: string | null): string | null {
  if (!model) return null;
  if (model.startsWith("claude")) return "/claude.svg";
  if (model.startsWith("gemini")) return "/gemini.svg";
  if (/^(gpt|o\d|chatgpt)/.test(model)) return "/openai-chatgpt.svg";
  return null;
}

/** Events that only code writes, even inside an agent's step. */
const CODE_KINDS = new Set(["typecheck", "answer.from_disk", "node.finished"]);

/**
 * The model behind an event, when a model really did it: an agent (the run's model), or the
 * Decisions API (always gpt-6-luna). Null for code: the sandbox, checks, gates, the run itself.
 */
function modelOf(e: RunEventView, runModel: string | null): string | null {
  const d = e.data ?? {};
  if (e.kind === "model.call" && typeof d.model === "string") return d.model;
  if (CODE_KINDS.has(e.kind)) return null;
  const label = actorOf(e).label;
  if (
    e.kind === "decision" ||
    label === "Decision model" ||
    label.startsWith("Evidence")
  )
    return "gpt-6-luna";
  // Plain "hunt" events are the hunt's own code; "hunt:<who>" ones are its agents.
  if (e.step.startsWith("hunt:")) return runModel;
  if (
    ["Investigator", "Engineer", "Judge", "Reproducer", "Diagnoser"].includes(
      label,
    ) ||
    e.kind === "model.reasoning" ||
    e.kind === "tool.call"
  )
    return runModel;
  return null;
}

/** A model's logo with its status in the corner, or the plain status dot for code. */
function StatusMark({
  e,
  model,
  status,
}: {
  e: RunEventView;
  model: string | null;
  status: string;
}) {
  const logo = modelLogo(modelOf(e, model));
  if (!logo)
    return (
      <span
        className={`size-1.5 shrink-0 translate-y-1.5 rounded-full ${status}`}
      />
    );
  return (
    <span
      className="relative mt-px size-3.5 shrink-0"
      title={modelOf(e, model) ?? undefined}
    >
      <Image
        src={logo}
        alt=""
        width={14}
        height={14}
        unoptimized
        className="size-3.5 object-contain"
      />
      <span
        className={`absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-white ${status}`}
      />
    </span>
  );
}

const DOT: Record<string, string> = {
  pass: "bg-green-600",
  fail: "bg-red-600",
  error: "bg-red-600",
  running: "bg-sky-500 animate-pulse",
  cancelled: "bg-neutral-400",
  skipped: "bg-neutral-300",
};

// ---------- data ----------

const RUNS_CHANGED = "rox:runs-changed";

/** Is a pipeline run going, and the last few runs. Polls, and reloads at once after a kill. */
export function useOverview() {
  const [data, setData] = useState<{
    active: RunView | null;
    recent: RunView[];
  }>({
    active: null,
    recent: [],
  });
  useEffect(() => {
    let gone = false;
    const load = () =>
      fetch("/api/runs", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && !gone) setData(d);
        })
        .catch(() => {});
    load();
    const t = setInterval(load, POLL_MS);
    window.addEventListener(RUNS_CHANGED, load);
    return () => {
      gone = true;
      clearInterval(t);
      window.removeEventListener(RUNS_CHANGED, load);
    };
  }, []);
  return data;
}

/**
 * The kill switch: ends the pipeline run now. No pause and no confirm: the run is terminated at
 * once and its sandbox destroyed; the trace lists what was killed.
 */
export function KillSwitch({
  runId,
  size = "md",
}: {
  runId: string;
  size?: "sm" | "md";
}) {
  const [state, setState] = useState<"idle" | "killing" | "error">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const kill = async () => {
    setState("killing");
    setProblem(null);
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/kill`, {
      method: "POST",
    }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
    } | null;
    window.dispatchEvent(new Event(RUNS_CHANGED));
    if (res?.ok || res?.status === 409) return setState("idle");
    setState("error");
    setProblem(body?.error ?? "The kill switch could not reach Rox.");
  };
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={kill}
        disabled={state === "killing"}
        title={problem ?? "Kill switch: terminate this run now"}
        className={`focusable inline-flex items-center gap-1.5 rounded-full border border-red-700 bg-red-600 font-semibold text-white shadow-sm hover:bg-red-700 disabled:opacity-60 ${
          size === "sm" ? "h-8 px-3 text-[12px]" : "h-8 px-3.5 text-[13px]"
        }`}
      >
        <OctagonXIcon className="size-4" aria-hidden="true" />
        {state === "killing" ? "Killing…" : "Kill switch"}
      </button>
      {problem && (
        <span role="alert" className="text-[11px] text-destructive">
          {problem}
        </span>
      )}
    </span>
  );
}

/** The kill switch for the message box: shown only while a pipeline run is going. */
export function PipelineKillSwitch() {
  const { active } = useOverview();
  return active ? <KillSwitch runId={active.id} size="sm" /> : null;
}

/** One run, live: its row and every event, over SSE. Reconnects where it left off. */
function useRunStream(id: string | null) {
  const [run, setRun] = useState<RunView | null>(null);
  const [events, setEvents] = useState<RunEventView[]>([]);
  useEffect(() => {
    setRun(null);
    setEvents([]);
    if (!id) return;
    let last = 0;
    let ended = false;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      source = new EventSource(
        `/api/runs/${encodeURIComponent(id)}/stream?after=${last}`,
      );
      source.addEventListener("run", (m) =>
        setRun(JSON.parse((m as MessageEvent).data)),
      );
      source.addEventListener("event", (m) => {
        const e = JSON.parse((m as MessageEvent).data) as RunEventView;
        if (e.seq <= last) return;
        last = e.seq;
        setEvents((prev) => [...prev, e]);
      });
      source.addEventListener("end", () => {
        ended = true;
        source?.close();
      });
      source.onerror = () => {
        source?.close();
        if (!ended) retry = setTimeout(open, 2000);
      };
    };
    open();
    return () => {
      ended = true;
      source?.close();
      clearTimeout(retry);
    };
  }, [id]);
  return { run, events };
}

/** Ticks every second while the run is going, so the duration moves. */
function useNow(live: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  return now;
}

// ---------- the sheet ----------

type HeaderBadge = { label: string; cls: string; live: boolean };

export function RunSheet({ apps }: { apps: SheetApp[] }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [badge, setBadge] = useState<HeaderBadge | null>(null);
  const { active } = useOverview();
  useEffect(() => {
    const show = (e: Event) => {
      setPicked((e as CustomEvent<string>).detail);
      setOpen(true);
    };
    window.addEventListener(OPEN_RUN, show);
    return () => window.removeEventListener(OPEN_RUN, show);
  }, []);
  const shown = picked ?? active?.id ?? null;
  const running = Boolean(active);
  useEffect(() => {
    if (!open || !shown) setBadge(null);
  }, [open, shown]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="run-sheet"
        style={{ right: open ? WIDTH : 0 }}
        className={`focusable fixed top-20 z-50 flex flex-col items-center gap-2 rounded-l-lg border border-r-0 px-1.5 py-3 text-[12px] font-semibold shadow-sm transition-[right,background-color] duration-300 ease-out ${
          running
            ? "border-green-800/40 bg-green-900 text-white hover:bg-green-800"
            : "border-ink/20 bg-white text-ink hover:bg-paper"
        }`}
      >
        {open ? (
          <PanelRightCloseIcon className="size-4" aria-hidden="true" />
        ) : (
          <PanelRightOpenIcon className="size-4" aria-hidden="true" />
        )}
        <span className="[writing-mode:vertical-rl] rotate-180 tracking-wide">
          {running ? "Running" : "No runs"}
        </span>
        {running && (
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-green-300 opacity-75" />
            <span className="relative inline-flex size-2 rounded-full bg-green-300" />
          </span>
        )}
      </button>

      <aside
        id="run-sheet"
        aria-label="Pipeline run"
        aria-hidden={!open}
        style={{ width: WIDTH }}
        className={`fixed inset-y-0 right-0 z-40 flex max-w-full flex-col border-l border-ink/20 bg-white shadow-2xl transition-transform duration-300 ease-out ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-ink/15 px-5">
          <div className="flex min-w-0 items-center gap-2">
            {picked && (
              <button
                type="button"
                onClick={() => setPicked(null)}
                aria-label="Back"
                className="focusable grid size-7 shrink-0 place-items-center rounded-md text-ink/70 hover:bg-ink/8"
              >
                <ArrowLeftIcon className="size-4" />
              </button>
            )}
            <h2 className="truncate font-rox text-[15px] font-semibold text-ink">
              {shown ? "Pipeline run" : "Pipeline"}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {active && open && <KillSwitch runId={active.id} size="sm" />}
            {shown && badge && (
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}
              >
                {badge.live && (
                  <span className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-current align-middle" />
                )}
                {badge.label}
              </span>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="focusable grid size-7 place-items-center rounded-md text-ink/60 hover:bg-ink/8 hover:text-ink"
            >
              <XIcon className="size-4" />
            </button>
          </div>
        </div>

        {open &&
          (shown ? (
            <RunDetail
              id={shown}
              onStatus={setBadge}
              onAsked={() => setOpen(false)}
            />
          ) : (
            <Empty apps={apps} onClose={() => setOpen(false)} />
          ))}
      </aside>
    </>
  );
}

const MIN_SUMMARY_PCT = 22;
const MAX_SUMMARY_PCT = 68;
const MIN_SUMMARY_PX = 140;
const MIN_EVENTS_PX = 200;

function RunDetail({
  id,
  onStatus,
  onAsked,
}: {
  id: string;
  onStatus: (badge: HeaderBadge | null) => void;
  /** After "Explain this run" handed the question to the chat. */
  onAsked: () => void;
}) {
  const { run, events } = useRunStream(id);
  const [tab, setTab] = useState<"steps" | "live">("live");
  // Percentage of the sheet height taken by the top summary card (null = natural height).
  const [summaryPct, setSummaryPct] = useState<number | null>(null);
  // Live events: every saved event of the run (run_events), replayed on open, then new ones as
  // they arrive. A refresh or a reopen shows the same full stream.
  const live = run ? !run.finishedAt : false;
  useEffect(() => {
    if (!run) {
      onStatus(null);
      return;
    }
    const s = shownStatus(run);
    onStatus({ label: s.label, cls: s.cls, live: !run.finishedAt });
  }, [run, onStatus]);
  const now = useNow(live);
  const container = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    pointerId: number;
    startY: number;
    startH: number;
    totalH: number;
  } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const clampSummaryPct = (px: number, totalH: number) => {
    const minPx = Math.max(MIN_SUMMARY_PX, (totalH * MIN_SUMMARY_PCT) / 100);
    const maxPx = Math.max(
      minPx,
      Math.min(totalH - MIN_EVENTS_PX, (totalH * MAX_SUMMARY_PCT) / 100),
    );
    const clamped = Math.min(maxPx, Math.max(minPx, px));
    return (clamped / totalH) * 100;
  };

  const startResize = (e: PointerEvent<HTMLDivElement>) => {
    const totalH = container.current?.getBoundingClientRect().height ?? 0;
    const startH = summary.current?.getBoundingClientRect().height ?? 0;
    if (totalH <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startH,
      totalH,
    };
  };

  const onResize = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    setSummaryPct(clampSummaryPct(d.startH + (e.clientY - d.startY), d.totalH));
  };

  const endResize = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === e.pointerId) drag.current = null;
  };

  const onResizeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const totalH = container.current?.getBoundingClientRect().height ?? 0;
    const currentH = summary.current?.getBoundingClientRect().height ?? 0;
    if (totalH <= 0) return;
    const step = totalH * 0.05 * (e.key === "ArrowUp" ? -1 : 1);
    setSummaryPct(clampSummaryPct(currentH + step, totalH));
  };

  const visible = useMemo(
    () =>
      tab === "live"
        ? events
        : events.filter(
            (e) => e.kind !== "model.call" && e.kind !== "tool.call",
          ),
    [events, tab],
  );
  const liveGroups = useMemo(
    () => (tab === "live" ? groupLiveEvents(visible) : []),
    [visible, tab],
  );

  // Follow new events, unless the reader scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on each new event
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [visible.length]);

  if (!run)
    return (
      <div className="grid flex-1 place-items-center text-[13px] text-ink/60">
        Loading the run…
      </div>
    );

  const ms = run.durationMs ?? now - new Date(run.startedAt).getTime();
  const lastStep = [...events]
    .reverse()
    .find((e) => e.kind !== "model.call" && e.kind !== "tool.call");

  return (
    <div ref={container} className="flex min-h-0 flex-1 flex-col">
      {/* Summary card */}
      <div
        ref={summary}
        style={summaryPct === null ? undefined : { height: `${summaryPct}%` }}
        className={`shrink-0 overflow-y-auto px-5 py-4 ${
          summaryPct === null ? "" : "min-h-[140px] max-h-[calc(100%-200px)]"
        }`}
      >
        <div className="rounded-xl border border-ink/15 bg-paper/50 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p
                className="truncate text-[14px] font-semibold text-ink"
                title={run.title ?? undefined}
              >
                {run.title ?? run.repo ?? "Pipeline run"}
              </p>
              {run.pr && (
                <p className="mt-0.5 truncate text-[12px] font-medium text-ink/75">
                  PR #{run.pr}
                </p>
              )}
            </div>
            {!live && (
              <button
                type="button"
                onClick={() => {
                  askRox(explainRunPrompt(run.id, run.title));
                  onAsked();
                }}
                title="Ask Rox to explain this run: root cause, files and lines, checks, and what to do next"
                className="focusable inline-flex h-7 shrink-0 items-center gap-1.5 rounded border border-ink/20 bg-white px-2.5 text-[10px] font-semibold text-ink hover:bg-paper"
              >
                <ActivityIcon aria-hidden="true" className="size-3.5" />
                Explain this run
              </button>
            )}
          </div>

          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
            <Meta label="Run">
              <span className="font-mono">{run.id.slice(0, 8)}</span>
              <button
                type="button"
                aria-label="Copy run id"
                onClick={() => navigator.clipboard?.writeText(run.id)}
                className="ml-1 text-ink/65 hover:text-ink"
              >
                <CopyIcon className="inline size-3" />
              </button>
            </Meta>
            <Meta label="Started">
              {new Date(run.startedAt).toLocaleString([], {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
            </Meta>
            <Meta label="Invoked" wide={!run.prAction}>
              {invoked(run)}
            </Meta>
            {run.prAction && (
              <Meta label="PR action">
                {run.prAction === "merge_pr" ? "Merge PR" : "Open PR"}
              </Meta>
            )}
          </dl>
        </div>

        <div className="mt-3 grid grid-cols-4 gap-2">
          <Stat
            label="Cost"
            icon={<CoinsIcon className="size-3.5 text-ink/75" />}
            value={
              run.dayBudgetUsd
                ? `${money(run.costUsd)} / $${run.dayBudgetUsd}`
                : money(run.costUsd)
            }
          />
          <Stat
            label="Duration"
            icon={<ClockIcon className="size-3.5 text-ink/75" />}
            value={duration(ms)}
          />
          <Stat
            label="Tokens"
            icon={<CpuIcon className="size-3.5 text-ink/75" />}
            value={tokens(run.tokensIn + run.tokensOut)}
            hint={`${run.modelCalls} calls`}
          />
          <Stat
            label="Events"
            icon={<ListTreeIcon className="size-3.5 text-ink/75" />}
            value={String(run.lastSeq)}
          />
        </div>

        {live && <MergeApproval runId={run.id} events={events} />}
        {lastStep && live && (
          <p className="mt-3 flex items-center gap-2 truncate text-[12px] text-ink/80">
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-sky-500" />
            <span className="font-medium text-ink">
              {actorOf(lastStep).label}:
            </span>
            <span className="truncate">{lastStep.title}</span>
          </p>
        )}
        {!live && (run.outcome || run.reason || run.prUrl) && (
          <div className="mt-3 space-y-1 text-[12px] text-ink/85">
            {run.outcome && (
              <p>
                <span className="font-semibold text-ink">Outcome:</span>{" "}
                {OUTCOME[run.outcome] ?? run.outcome}
              </p>
            )}
            {run.reason && run.outcome !== "fixed" && (
              <p>
                <span className="font-semibold text-ink">Why it stopped:</span>{" "}
                {run.reason}
              </p>
            )}
            {run.prUrl && (
              <a
                href={run.prUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-green-800 underline underline-offset-2"
              >
                {run.prMergedAt ? "Merged pull request" : "Pull request"}
                <ExternalLinkIcon className="size-3" />
              </a>
            )}
          </div>
        )}
      </div>

      {/* Minimal height adjuster for the events space */}
      <div
        role="slider"
        aria-orientation="vertical"
        aria-label="Resize events height"
        aria-valuemin={100 - MAX_SUMMARY_PCT}
        aria-valuemax={100 - MIN_SUMMARY_PCT}
        aria-valuenow={summaryPct === null ? 50 : Math.round(100 - summaryPct)}
        tabIndex={0}
        title="Drag up or down to adjust events height (double-click to reset)"
        onPointerDown={startResize}
        onPointerMove={onResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={() => setSummaryPct(null)}
        onKeyDown={onResizeKey}
        className="focusable group flex shrink-0 cursor-row-resize select-none items-center justify-center border-y border-ink/15 bg-paper/45 py-1.5 transition-colors hover:bg-ink/8 active:bg-ink/12"
      >
        <span className="h-1 w-10 rounded-full bg-ink/30 transition-colors group-hover:bg-ink/55 group-active:bg-ink/75" />
      </div>

      {/* Timeline */}
      <div className="flex min-h-[200px] flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between px-5 pt-3 pb-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-ink/85">
            Progress
          </p>
          <div className="flex rounded-md border border-ink/15 p-0.5 text-[11px]">
            {(
              [
                ["steps", "Key steps"],
                ["live", "Live events"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex items-center gap-1 rounded px-2 py-0.5 ${tab === id ? "bg-ink text-white" : "text-ink/70 hover:text-ink"}`}
              >
                {id === "live" && live && (
                  <span className="size-1.5 animate-pulse rounded-full bg-red-500" />
                )}
                {label}
              </button>
            ))}
          </div>
        </div>
        <div
          ref={list}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-5 pb-6"
        >
          {visible.length === 0 ? (
            <p className="py-6 text-center text-[12px] text-ink/55">
              {tab === "steps"
                ? "Waiting for the first step…"
                : live
                  ? "Listening… every agent step, model call and tool call shows here the moment it happens."
                  : "This run saved no events."}
            </p>
          ) : tab === "live" ? (
            <ol className="space-y-1 font-sans text-[12px]">
              {liveGroups.map((group) =>
                group.items.length === 1 ? (
                  <LiveRow
                    key={group.key}
                    e={group.items[0]}
                    model={run?.model ?? null}
                  />
                ) : (
                  <LiveGroup
                    key={group.key}
                    group={group}
                    model={run?.model ?? null}
                  />
                ),
              )}
            </ol>
          ) : (
            <ol className="relative">
              {visible.map((e, i) => (
                <EventRow
                  key={e.seq}
                  e={e}
                  last={i === visible.length - 1}
                  model={run?.model ?? null}
                />
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}

const MERGE_KINDS = new Set([
  "merge.awaiting",
  "merge.rejected",
  "merge.expired",
  "pr.merged",
  "pr.merge_failed",
]);

/**
 * Merge PR is on and the fix was accepted: the run waits for a human. Approve merges (code, in the
 * workflow); Reject leaves the pull request open. Shown while the last merge event is the question.
 */
function MergeApproval({
  runId,
  events,
}: {
  runId: string;
  events: RunEventView[];
}) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const last = [...events].reverse().find((e) => MERGE_KINDS.has(e.kind));
  if (last?.kind !== "merge.awaiting") return null;
  const data = (last.data ?? {}) as {
    number?: number;
    url?: string;
    until?: string;
  };
  const answer = async (approve: boolean) => {
    setBusy(approve ? "approve" : "reject");
    setNote(null);
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/merge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approve }),
    }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as {
      ok?: boolean;
      message?: string;
    } | null;
    setNote({
      ok: Boolean(body?.ok),
      text: body?.message ?? "The answer could not be sent. Try again.",
    });
    setBusy(null);
  };
  return (
    <div className="mt-3 rounded-lg border border-amber-600/40 bg-amber-50 p-3">
      <p className="text-[13px] font-semibold text-ink">
        Merge pull request #{data.number}?
      </p>
      <p className="mt-0.5 text-[12px] text-ink/75">
        Every check passed and the reviewer accepted the fix. Approve to merge
        it now, or Reject to leave it open
        {data.until
          ? ` (waits until ${new Date(data.until).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })})`
          : ""}
        .
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy !== null || note?.ok === true}
          onClick={() => void answer(true)}
          className="focusable inline-flex h-7 items-center rounded-md bg-green-800 px-3 text-[12px] font-semibold text-white hover:bg-green-900 disabled:opacity-60"
        >
          {busy === "approve" ? "Approving…" : "Approve and merge"}
        </button>
        <button
          type="button"
          disabled={busy !== null || note?.ok === true}
          onClick={() => void answer(false)}
          className="focusable inline-flex h-7 items-center rounded-md border border-ink/25 bg-white px-3 text-[12px] font-semibold text-ink hover:bg-paper disabled:opacity-60"
        >
          {busy === "reject" ? "Rejecting…" : "Reject"}
        </button>
        {data.url && (
          <a
            href={data.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[12px] font-medium text-green-800 underline underline-offset-2"
          >
            Open the pull request
            <ExternalLinkIcon className="size-3" />
          </a>
        )}
      </div>
      {note && (
        <p
          role={note.ok ? "status" : "alert"}
          className={`mt-2 text-[12px] ${note.ok ? "text-green-900" : "text-destructive"}`}
        >
          {note.text}
        </p>
      )}
    </div>
  );
}

/** The status to show: a run whose agent gave up or hit trouble did not succeed. */
export function shownStatus(run: RunView): { label: string; cls: string } {
  if (run.awaitingApproval)
    return {
      label: "Approval",
      cls: "bg-amber-50 text-amber-800 border-amber-300",
    };
  if (run.status === "succeeded" && run.outcome === "gave_up")
    return { label: "Gave up", cls: "bg-red-50 text-red-800 border-red-200" };
  if (run.status === "succeeded" && run.outcome === "infra")
    return {
      label: "Stopped",
      cls: "bg-amber-50 text-amber-800 border-amber-200",
    };
  return STATUS[run.status];
}

const preciseClock = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, "0")}`;
};

type LiveEventGroup = {
  key: number;
  label: string;
  items: RunEventView[];
};

/** Groups consecutive live events from the same actor so repeated entries collapse cleanly. */
function groupLiveEvents(events: RunEventView[]): LiveEventGroup[] {
  const groups: LiveEventGroup[] = [];
  for (const e of events) {
    const label = actorOf(e).label;
    const prev = groups.at(-1);
    if (prev && prev.label === label) {
      prev.items.push(e);
    } else {
      groups.push({ key: e.seq, label, items: [e] });
    }
  }
  return groups;
}

function liveSummary(e: RunEventView): string {
  const d = e.data ?? {};
  return e.kind === "model.call"
    ? `model call ${String(d.model ?? "")} · ${tokens(Number(d.in ?? 0))} in · ${tokens(Number(d.out ?? 0))} out · ${money(Number(d.usd ?? 0))}`
    : e.title;
}

function groupStatusDot(items: RunEventView[]): string {
  const last = items[items.length - 1];
  if (last?.status === "running") return DOT.running;
  if (items.some((e) => e.status === "error" || e.status === "fail"))
    return DOT.fail;
  if (items.some((e) => e.status === "pass")) return DOT.pass;
  if (last?.status && DOT[last.status]) return DOT[last.status];
  return "bg-ink/25";
}

/** Consecutive live events from the same actor, collapsed by default with a chevron toggle. */
function LiveGroup({
  group,
  model,
}: {
  group: LiveEventGroup;
  model: string | null;
}) {
  const [open, setOpen] = useState(false);
  const first = group.items[0];
  const last = group.items[group.items.length - 1];
  return (
    <li className="rounded-md border border-ink/15 bg-paper/45">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="focusable flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left hover:bg-paper"
      >
        <span className="shrink-0 tabular-nums text-ink/75">
          {preciseClock(first.at)}
        </span>
        <StatusMark
          e={first}
          model={model}
          status={groupStatusDot(group.items)}
        />
        <span className="w-24 shrink-0 truncate font-sans font-semibold text-ink">
          {group.label}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="shrink-0 rounded-full bg-ink/10 px-1.5 py-0.5 font-sans text-[10.5px] leading-none font-semibold text-ink">
            {group.items.length} events
          </span>
          <span className="min-w-0 flex-1 truncate text-ink/85">
            {liveSummary(last)}
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            className={`size-3.5 shrink-0 text-ink/75 transition-transform duration-150 ${
              open ? "rotate-180" : ""
            }`}
          />
        </span>
      </button>
      {open && (
        <ol className="space-y-0.5 border-t border-ink/12 py-1 pl-3">
          {group.items.map((e) => (
            <LiveRow key={e.seq} e={e} model={model} />
          ))}
        </ol>
      )}
    </li>
  );
}

/** One live event: when, which agent, what it did. */
function LiveRow({ e, model }: { e: RunEventView; model: string | null }) {
  const actor = actorOf(e);
  const what = liveSummary(e);
  return (
    <li className="flex gap-2 rounded-md px-1.5 py-1 hover:bg-paper">
      <span className="shrink-0 tabular-nums text-ink/75">
        {preciseClock(e.at)}
      </span>
      <StatusMark
        e={e}
        model={model}
        status={e.status ? (DOT[e.status] ?? "bg-ink/40") : "bg-ink/35"}
      />
      <span className="w-24 shrink-0 truncate font-sans font-semibold text-ink">
        {actor.label}
      </span>
      <span className="min-w-0 flex-1 break-words text-ink">
        <span className="text-ink/70">{e.kind} </span>
        {what.slice(0, 300)}
        {e.ms ? <span className="text-ink/70"> · {duration(e.ms)}</span> : null}
      </span>
    </li>
  );
}

function EventRow({
  e,
  last,
  model,
}: {
  e: RunEventView;
  last: boolean;
  model: string | null;
}) {
  const actor = actorOf(e);
  const logo = modelLogo(modelOf(e, model));
  const compact = e.kind === "model.call" || e.kind === "tool.call";
  const d = e.data ?? {};
  const detail =
    e.kind === "model.call"
      ? `${tokens(Number(d.in ?? 0))} in · ${tokens(Number(d.out ?? 0))} out · ${money(Number(d.usd ?? 0))}`
      : typeof d.summary === "string"
        ? d.summary
        : typeof d.reason === "string"
          ? d.reason
          : null;

  return (
    <li className="relative flex gap-3 pb-3">
      {!last && (
        <span
          className="absolute top-4 bottom-0 left-[9px] w-px bg-ink/15"
          aria-hidden="true"
        />
      )}
      <span
        className={`relative z-10 mt-0.5 grid size-[19px] shrink-0 place-items-center rounded-full border border-ink/20 bg-white text-ink/80 [&_svg]:size-2.5 ${compact ? "scale-90 opacity-85" : ""}`}
      >
        {logo ? (
          <Image
            src={logo}
            alt=""
            width={12}
            height={12}
            unoptimized
            title={modelOf(e, model) ?? undefined}
            className="size-3 object-contain"
          />
        ) : null}
        {logo && e.status ? (
          <span
            className={`absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-white ${DOT[e.status] ?? "bg-ink/40"}`}
          />
        ) : !logo && e.status ? (
          <span
            className={`size-2 rounded-full ${
              e.kind.startsWith("kill.") || e.kind === "run.killed"
                ? "bg-red-600"
                : (DOT[e.status] ?? "bg-ink/40")
            }`}
          />
        ) : logo ? null : (
          actor.icon
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p
            className={`min-w-0 text-[12px] ${compact ? "text-ink/80" : "text-ink"}`}
          >
            <span
              className={`mr-1.5 font-semibold ${compact ? "text-ink/85" : "text-ink"}`}
            >
              {e.kind === "model.call"
                ? "Model"
                : e.kind === "tool.call"
                  ? "Tool"
                  : actor.label}
            </span>
            <span className={compact ? "text-[11px]" : ""}>
              {e.kind === "model.call"
                ? String(d.model ?? "")
                : e.title.slice(0, compact ? 90 : 200)}
            </span>
          </p>
          <span className="shrink-0 text-[10.5px] tabular-nums text-ink/70">
            {e.ms ? `${duration(e.ms)} · ` : ""}
            {clock(e.at)}
          </span>
        </div>
        {detail && (
          <p
            className={`mt-0.5 line-clamp-2 text-[11.5px] ${compact ? "text-ink/75" : "text-ink/80"}`}
          >
            {detail}
          </p>
        )}
        {e.attempt && e.attempt > 1 && (
          <p className="mt-0.5 text-[11px] text-amber-700">
            Retried after a crash (attempt {e.attempt})
          </p>
        )}
      </div>
    </li>
  );
}

function Meta({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-2" : ""}`}>
      <dt className="text-[10.5px] font-semibold uppercase tracking-wider text-ink/80">
        {label}
      </dt>
      <dd className="truncate font-medium text-ink">{children}</dd>
    </div>
  );
}

function Stat({
  label,
  icon,
  value,
  hint,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-sm border border-ink/20 bg-white px-2.5 py-2">
      <div className="flex items-center justify-between gap-1">
        <p className="text-[11px] font-semibold text-ink/85">{label}</p>
        {icon}
      </div>
      <p className="mt-1 text-[14px] font-semibold tabular-nums text-ink">
        {value}
      </p>
      {hint && (
        <p className="truncate text-[10.5px] font-medium text-ink/70">{hint}</p>
      )}
    </div>
  );
}

// ---------- nothing running ----------

function Empty({ apps, onClose }: { apps: SheetApp[]; onClose: () => void }) {
  const demo = apps.some((a) => a.demo);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
      <div className="flex flex-col items-center text-center">
        <IdleIllustration />
        <p className="mt-4 font-rox text-[16px] font-semibold text-ink">
          Nothing is running right now
        </p>
        <p className="mt-1 max-w-xs text-[12.5px] text-ink/60">
          {demo
            ? "Start a demo run, a pull request, a failed CI run or a Sentry error on the bundled app, and its steps show here live."
            : "Rox starts on its own when a trigger fires: a pull request, a failed CI run or a Sentry error. Its steps show here live."}
        </p>
        {demo && (
          <Link
            href="/home/traps"
            onClick={onClose}
            className="mt-3 inline-flex h-8 items-center rounded-md bg-ink px-3 text-[12.5px] font-semibold text-white hover:bg-ink/90"
          >
            Open demo runs and trap packs
          </Link>
        )}
      </div>

      <section className="mt-7">
        <p className="text-[11px] font-bold uppercase tracking-wider text-ink/85">
          Connected apps
        </p>
        <ul className="mt-2 divide-y divide-ink/10 rounded-xl border border-ink/15">
          {apps.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
              <Brand id={a.id} size={20} />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-ink">{a.name}</p>
                <p className="truncate text-[11.5px] text-ink/55">{a.detail}</p>
              </div>
              {a.demo ? (
                <span className="rounded-full bg-ink/7 px-2 py-0.5 text-[11px] font-medium text-ink">
                  Demo
                </span>
              ) : a.connected ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-medium text-green-800">
                  <CheckIcon className="size-3" />
                  Connected
                </span>
              ) : (
                <Link
                  href="/home/connections"
                  className="text-[11.5px] font-medium text-ink underline underline-offset-2"
                >
                  Connect
                </Link>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-5 rounded-xl border border-dashed border-ink/25 bg-paper/50 p-4">
        <p className="text-[13px] font-medium text-ink">
          Configure more trigger points
        </p>
        <p className="mt-0.5 text-[12px] text-ink/60">
          Choose which events wake Rox, its model, day budget, time limit and
          whether it merges.
        </p>
        <Link
          href="/home/settings?tab=workflow"
          className="btn btn-secondary mt-3 inline-flex"
        >
          Open settings
        </Link>
      </section>

      <section className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-ink/15 bg-paper/40 px-4 py-3">
        <p className="text-[13px] font-medium text-ink">View recent runs</p>
        <Link
          href="/home/runs"
          onClick={onClose}
          className="btn btn-secondary inline-flex shrink-0"
        >
          View runs
        </Link>
      </section>
    </div>
  );
}

/** A pipeline node at rest: a card with its toolbar, wired to nothing. */
function IdleIllustration() {
  return (
    <svg
      viewBox="0 0 320 170"
      className="w-full max-w-[300px]"
      role="img"
      aria-label="An idle pipeline step"
    >
      <g
        fill="none"
        stroke="currentColor"
        className="text-ink/25"
        strokeWidth="1.5"
      >
        <path d="M10 92h58" />
        <path d="M252 72h26a8 8 0 0 1 8 8v-20a8 8 0 0 1 8-8h16" />
        <path d="M252 104h26a8 8 0 0 0 8-8v30a8 8 0 0 0 8 8h16" />
      </g>
      <path d="M118 34h84l10 16H108z" className="fill-ink/10" />
      <g
        className="text-ink/45"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M127 39.5v6l5-3z" />
        <circle cx="144" cy="42.5" r="3" />
        <rect x="155" y="41" width="6" height="5" rx="1" />
        <path d="M156.5 41v-1.5a1.5 1.5 0 0 1 3 0V41" />
        <rect x="170" y="39.5" width="5" height="5" rx="1" />
        <rect x="172" y="41.5" width="5" height="5" rx="1" />
        <path d="M184 40h7M185 40l.6 6h4.8l.6-6" />
      </g>
      <rect
        x="68"
        y="50"
        width="184"
        height="98"
        rx="14"
        className="fill-white stroke-ink/20"
        strokeWidth="1.5"
      />
      <rect
        x="62"
        y="80"
        width="8"
        height="24"
        rx="3"
        className="fill-ink/12"
      />
      <rect
        x="250"
        y="62"
        width="8"
        height="18"
        rx="3"
        className="fill-ink/12"
      />
      <rect
        x="250"
        y="96"
        width="8"
        height="18"
        rx="3"
        className="fill-ink/12"
      />
      <rect
        x="84"
        y="64"
        width="72"
        height="9"
        rx="4.5"
        className="fill-ink/12"
      />
      <rect
        x="208"
        y="62"
        width="30"
        height="14"
        rx="5"
        className="fill-ink/8"
      />
      <rect
        x="84"
        y="86"
        width="110"
        height="7"
        rx="3.5"
        className="fill-ink/8"
      />
      <rect
        x="84"
        y="99"
        width="78"
        height="7"
        rx="3.5"
        className="fill-ink/8"
      />
      <rect
        x="84"
        y="116"
        width="154"
        height="20"
        rx="6"
        className="fill-ink/6"
      />
      <rect
        x="214"
        y="120"
        width="18"
        height="12"
        rx="6"
        className="fill-ink/15"
      />
      <circle cx="221" cy="126" r="4" className="fill-white" />
    </svg>
  );
}
