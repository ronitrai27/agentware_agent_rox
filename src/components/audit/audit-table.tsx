"use client";

import {
  ArrowDownUpIcon,
  BotIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CopyIcon,
  DownloadIcon,
  GlobeIcon,
  LockIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { openRun } from "@/components/runs/run-sheet";
import { Brand, type BrandId } from "@/components/setup/brand";
import type {
  AuditChainStatus,
  AuditEntry,
  AuditStream,
  AuditVerdict,
} from "@/lib/audit";

const POLL_MS = 5000;
const PAGE_SIZES = [10, 25, 50];

type Tab = "all" | AuditStream;
const TABS: { id: Tab; label: string; match: (e: AuditEntry) => boolean }[] = [
  { id: "all", label: "All audited", match: () => true },
  {
    id: "chain",
    label: "Chain log",
    match: (e) => e.stream === "chain",
  },
  {
    id: "guardrails",
    label: "Guardrails & Agent",
    match: (e) => e.stream === "guardrails",
  },
  {
    id: "pipeline",
    label: "Pipeline & Gates",
    match: (e) => e.stream === "pipeline",
  },
  {
    id: "webhooks",
    label: "Webhooks",
    match: (e) => e.stream === "webhooks",
  },
];

type SortKey = "time" | "seq";

const STREAM_BADGE: Record<AuditStream, { label: string; cls: string }> = {
  chain: {
    label: "Chain log",
    cls: "bg-green-50 text-green-900 border-green-800/25",
  },
  guardrails: {
    label: "Guardrail",
    cls: "bg-sky-50 text-sky-900 border-sky-200",
  },
  pipeline: {
    label: "Pipeline",
    cls: "bg-violet-50 text-violet-900 border-violet-200",
  },
  webhooks: {
    label: "Webhook",
    cls: "bg-amber-50 text-amber-900 border-amber-200",
  },
};

const VERDICT_BADGE: Record<AuditVerdict, { label: string; cls: string }> = {
  PASS: { label: "Pass", cls: "bg-green-700" },
  ALLOW: { label: "Allow", cls: "bg-emerald-700" },
  INFO: { label: "Recorded", cls: "bg-neutral-600" },
  FAIL: { label: "Fail", cls: "bg-amber-600" },
  DENY: { label: "Blocked", cls: "bg-red-600" },
};

const BRAND_SOURCES = new Set<string>([
  "github",
  "sentry",
  "slack",
  "telegram",
  "vercel",
  "grafana",
  "betterstack",
  "linear",
  "posthog",
  "docker",
]);

const since = (iso: string) => {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};

function SourceMark({
  source,
  actorRaw,
}: {
  source: string;
  actorRaw: string;
}) {
  if (BRAND_SOURCES.has(source))
    return <Brand id={source as BrandId} size={16} />;
  if (source === "guardrail")
    return <ShieldCheckIcon className="size-4 text-green-800" />;
  if (source === "mcp" || actorRaw === "agent:chat")
    return <BotIcon className="size-4 text-ink/70" />;
  if (source === "demo")
    return <SparklesIcon className="size-4 text-green-800" />;
  if (source === "web" || actorRaw.startsWith("user:"))
    return <UserIcon className="size-4 text-ink/60" />;
  if (source === "cli") return <TerminalIcon className="size-4 text-ink/60" />;
  return <GlobeIcon className="size-4 text-ink/60" />;
}

export function AuditTable({
  initialEntries,
  initialChain,
}: {
  initialEntries: AuditEntry[];
  initialChain: AuditChainStatus | null;
}) {
  const [entries, setEntries] = useState(initialEntries);
  const [chain, setChain] = useState(initialChain);
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [verdict, setVerdict] = useState("all");
  const [source, setSource] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "time",
    desc: true,
  });
  const [size, setSize] = useState(10);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const [copied, setCopied] = useState(false);

  // Live refresh every 5 seconds, matching the Runs table.
  useEffect(() => {
    let gone = false;
    const t = setInterval(() => {
      fetch("/api/audit", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d?.entries || gone) return;
          setEntries(d.entries);
          if ("chain" in d) setChain(d.chain);
        })
        .catch(() => {});
    }, POLL_MS);
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, []);

  const counts = useMemo(
    () =>
      Object.fromEntries(
        TABS.map((t) => [t.id, entries.filter(t.match).length]),
      ) as Record<Tab, number>,
    [entries],
  );

  const sources = useMemo(() => {
    const uniq = new Set(entries.map((e) => e.source).filter(Boolean));
    return ["all", ...Array.from(uniq).sort()];
  }, [entries]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = TABS.find((t) => t.id === tab)?.match ?? (() => true);
    const list = entries.filter(
      (e) =>
        match(e) &&
        (verdict === "all" || e.verdict === verdict) &&
        (source === "all" || e.source === source) &&
        (!q ||
          [
            e.actionLabel,
            e.type,
            e.actor,
            e.source,
            e.target,
            e.detail,
            e.runId,
            e.sessionId,
            e.hash,
            e.seq != null ? `#${e.seq}` : "",
          ]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(q))),
    );
    const val = (e: AuditEntry) =>
      sort.key === "seq" ? (e.seq ?? -1) : new Date(e.occurredAt).getTime();
    return list.sort((a, b) => (val(a) - val(b)) * (sort.desc ? -1 : 1));
  }, [entries, tab, verdict, source, query, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * size, current * size);
  const flagged = entries.filter(
    (e) => e.verdict === "DENY" || e.verdict === "FAIL",
  ).length;

  const toggleSort = (key: SortKey) =>
    setSort((s) => ({ key, desc: s.key === key ? !s.desc : true }));

  const exportCsv = () => {
    const head = [
      "occurred_at",
      "stream",
      "seq",
      "actor",
      "source",
      "type",
      "action",
      "target",
      "verdict",
      "detail",
      "run_id",
      "session_id",
      "hash",
      "prev_hash",
      "data",
    ];
    const cell = (v: unknown) => `"${String(v ?? "").replaceAll('"', '""')}"`;
    const body = rows.map((e) =>
      [
        e.occurredAt,
        e.stream,
        e.seq ?? "",
        e.actor,
        e.source,
        e.type,
        e.actionLabel,
        e.target ?? "",
        e.verdict,
        e.detail,
        e.runId ?? "",
        e.sessionId ?? "",
        e.hash ?? "",
        e.prevHash ?? "",
        JSON.stringify(e.data),
      ]
        .map(cell)
        .join(","),
    );
    const url = URL.createObjectURL(
      new Blob([[head.join(","), ...body].join("\n")], {
        type: "text/csv;charset=utf-8",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "rox-audit-log.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyPayload = async (entry: AuditEntry) => {
    await navigator.clipboard
      .writeText(JSON.stringify(entry, null, 2))
      .catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="-my-4 flex min-h-[calc(100svh-5.5rem)] w-full flex-col sm:-my-7">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-rox text-[22px] font-semibold text-ink">
              Audit log
            </h2>
            {chain && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  chain.ok
                    ? "border-green-800/25 bg-green-50 text-green-900"
                    : "border-red-300 bg-red-50 text-red-800"
                }`}
              >
                {chain.ok ? (
                  <LockIcon className="size-3" />
                ) : (
                  <ShieldAlertIcon className="size-3" />
                )}
                {chain.ok
                  ? `Hash chain intact · ${chain.checked} rows`
                  : `Chain break at seq #${chain.firstBadSeq}`}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[13px] text-ink/60">
            {entries.length === 0
              ? "No audited events recorded yet."
              : flagged > 0
                ? `${flagged} blocked or failed event${flagged === 1 ? "" : "s"} across ${entries.length} audited records`
                : "Tamper-evident ledger, guardrails, pipeline gates, and verified webhooks"}
          </p>
        </div>

        <button
          type="button"
          onClick={exportCsv}
          disabled={rows.length === 0}
          className="btn btn-primary mr-10"
        >
          <DownloadIcon className="size-4" />
          Export CSV
        </button>
      </div>

      <div className="mt-5 flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-ink/15 bg-white shadow-sm">
        {/* Tabs */}
        <div
          role="tablist"
          className="flex shrink-0 overflow-x-auto border-b border-ink/12 bg-paper/50"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => {
                setTab(t.id);
                setPage(1);
              }}
              className={`flex shrink-0 items-center gap-2 border-r border-ink/10 px-4 py-2.5 text-[13px] font-medium transition-colors ${
                tab === t.id
                  ? "bg-white text-ink"
                  : "text-ink/60 hover:bg-white/60 hover:text-ink"
              }`}
            >
              {t.label}
              <span className="rounded-md bg-ink/8 px-1.5 text-[11px] tabular-nums text-ink/70">
                {counts[t.id]}
              </span>
            </button>
          ))}
        </div>

        {/* Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3">
          <label className="relative w-full max-w-xs">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink/40" />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search actions, actors, targets, hashes"
              className="focusable h-9 w-full rounded-lg border border-ink/15 bg-white pr-3 pl-8 text-[13px] text-ink placeholder:text-ink/40"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex h-9 items-center gap-2 rounded-lg border border-ink/15 pl-3 text-[13px] text-ink/60">
              Verdict:
              <select
                value={verdict}
                onChange={(e) => {
                  setVerdict(e.target.value);
                  setPage(1);
                }}
                className="h-full rounded-r-lg bg-paper/60 px-2 font-medium text-ink"
              >
                <option value="all">All verdicts</option>
                <option value="PASS">Pass</option>
                <option value="ALLOW">Allow</option>
                <option value="INFO">Recorded</option>
                <option value="FAIL">Fail</option>
                <option value="DENY">Blocked</option>
              </select>
            </label>
            <label className="flex h-9 items-center gap-2 rounded-lg border border-ink/15 pl-3 text-[13px] text-ink/60">
              Source:
              <select
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  setPage(1);
                }}
                className="h-full rounded-r-lg bg-paper/60 px-2 font-medium text-ink capitalize"
              >
                {sources.map((s) => (
                  <option key={s} value={s} className="capitalize">
                    {s === "all" ? "All sources" : s}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => setSort((s) => ({ key: "time", desc: !s.desc }))}
              className="btn btn-secondary h-9"
            >
              <ArrowDownUpIcon className="size-3.5" />
              {sort.key === "time" && !sort.desc ? "Oldest" : "Newest"}
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="flex flex-1 flex-col overflow-x-auto">
          <table className="w-full min-w-[960px] border-collapse text-left">
            <thead>
              <tr className="border-y border-ink/40 bg-paper/60 text-[12px] font-semibold text-ink">
                <th className="px-4 py-2.5 font-semibold">
                  <SortHead
                    label="Event"
                    on={sort.key === "time"}
                    onClick={() => toggleSort("time")}
                  />
                </th>
                <th className="px-4 py-2.5 font-semibold">Actor & Source</th>
                <th className="px-4 py-2.5 font-semibold">Target</th>
                <th className="px-4 py-2.5 font-semibold">
                  <SortHead
                    label="Stream & Proof"
                    on={sort.key === "seq"}
                    onClick={() => toggleSort("seq")}
                  />
                </th>
                <th className="px-4 py-2.5 font-semibold">Verdict</th>
                <th className="sticky right-0 bg-paper/95 px-4 py-2.5 text-right font-semibold">
                  Action
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0
                ? null
                : shown.map((e) => {
                    const streamMeta = STREAM_BADGE[e.stream];
                    const verdictMeta = VERDICT_BADGE[e.verdict];
                    return (
                      <tr
                        key={e.id}
                        className="group border-b border-ink/20 transition-colors hover:bg-paper/50"
                      >
                        <td className="max-w-[250px] px-4 py-3">
                          <p
                            className="truncate text-[13px] font-semibold text-ink"
                            title={e.actionLabel}
                          >
                            {e.actionLabel}
                          </p>
                          <p
                            className="mt-0.5 truncate text-[11.5px] text-ink/70"
                            title={e.occurredAt}
                          >
                            <span className="font-mono">{e.type}</span>
                            {" · "}
                            {since(e.occurredAt)}
                          </p>
                        </td>
                        <td className="max-w-[190px] px-4 py-3">
                          <div className="flex items-center gap-2">
                            <SourceMark
                              source={e.source}
                              actorRaw={e.actorRaw}
                            />
                            <p className="truncate text-[13px] font-medium text-ink">
                              {e.actor}
                            </p>
                          </div>
                          <p className="mt-0.5 truncate text-[11.5px] text-ink/70 capitalize">
                            {e.source}
                          </p>
                        </td>
                        <td className="max-w-[220px] px-4 py-3">
                          <p
                            className="truncate text-[13px] font-medium text-ink"
                            title={e.target ?? undefined}
                          >
                            {e.target ?? "Account"}
                          </p>
                          <p
                            className="mt-0.5 truncate text-[11.5px] text-ink/60"
                            title={e.detail}
                          >
                            {e.detail}
                          </p>
                        </td>
                        <td className="max-w-[190px] px-4 py-3">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${streamMeta.cls}`}
                          >
                            {streamMeta.label}
                          </span>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-ink/65">
                            {e.hash
                              ? `#${e.seq} · ${e.hash.slice(0, 10)}`
                              : e.runId
                                ? `run ${e.runId.slice(0, 8)}`
                                : e.sessionId
                                  ? `chat ${e.sessionId.slice(0, 8)}`
                                  : "verified"}
                          </p>
                        </td>
                        <td className="max-w-[200px] px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border border-white px-2 py-0.5 text-[11.5px] font-medium text-white ${verdictMeta.cls}`}
                          >
                            {verdictMeta.label}
                          </span>
                          <p
                            className="mt-0.5 truncate text-[11.5px] text-ink/55"
                            title={e.detail}
                          >
                            {e.detail}
                          </p>
                        </td>
                        <td className="sticky right-0 bg-white px-4 py-3 text-right transition-colors group-hover:bg-paper">
                          <button
                            type="button"
                            onClick={() => {
                              setCopied(false);
                              setSelected(e);
                            }}
                            className="focusable inline-flex h-8 items-center gap-1 rounded border border-green-800/40 bg-white px-3 text-[12px] text-black hover:bg-green-50"
                          >
                            Inspect
                            <ChevronRightIcon className="size-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>
          {shown.length === 0 && (
            <div className="grid flex-1 place-items-center px-4 py-12 text-center text-[13px] text-ink/55">
              <p className="max-w-md">
                {entries.length === 0
                  ? "No audit records yet. Actions, guardrails, pipeline gates, and webhooks appear here automatically."
                  : "No audit record matches these filters."}
              </p>
            </div>
          )}
        </div>

        {/* Pagination */}
        <div className="mt-auto flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-ink/12 bg-paper/40 px-4 py-2.5 text-[12.5px] text-ink/65">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous page"
              disabled={current === 1}
              onClick={() => setPage(current - 1)}
              className="grid size-7 place-items-center rounded-md hover:bg-white disabled:opacity-35"
            >
              <ChevronLeftIcon className="size-4" />
            </button>
            {Array.from({ length: pages }, (_, i) => i + 1)
              .filter(
                (n) => n === 1 || n === pages || Math.abs(n - current) <= 1,
              )
              .map((n, i, list) => (
                <span key={n} className="flex items-center">
                  {i > 0 && n - list[i - 1] > 1 && (
                    <span className="px-1 text-ink/40">…</span>
                  )}
                  <button
                    type="button"
                    onClick={() => setPage(n)}
                    aria-current={n === current ? "page" : undefined}
                    className={`grid h-7 min-w-7 place-items-center rounded-md px-1.5 tabular-nums ${
                      n === current
                        ? "border border-ink/15 bg-white font-semibold text-ink"
                        : "hover:bg-white"
                    }`}
                  >
                    {n}
                  </button>
                </span>
              ))}
            <button
              type="button"
              aria-label="Next page"
              disabled={current === pages}
              onClick={() => setPage(current + 1)}
              className="grid size-7 place-items-center rounded-md hover:bg-white disabled:opacity-35"
            >
              <ChevronRightIcon className="size-4" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            Show
            <select
              value={size}
              onChange={(e) => {
                setSize(Number(e.target.value));
                setPage(1);
              }}
              className="h-7 rounded-md border border-ink/15 bg-white px-1.5 text-ink"
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            per page
            <span className="ml-2 tabular-nums">
              {rows.length === 0
                ? "0"
                : `${(current - 1) * size + 1}–${Math.min(current * size, rows.length)}`}{" "}
              of {rows.length}
            </span>
          </div>
        </div>
      </div>

      {/* Inspect drawer */}
      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button
            type="button"
            aria-label="Close audit details"
            onClick={() => setSelected(null)}
            className="flex-1 bg-ink/30"
          />
          <aside className="flex h-full w-full max-w-lg flex-col border-l border-ink/20 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-ink/15 bg-paper/60 px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium text-white ${VERDICT_BADGE[selected.verdict].cls}`}
                  >
                    {VERDICT_BADGE[selected.verdict].label}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${STREAM_BADGE[selected.stream].cls}`}
                  >
                    {STREAM_BADGE[selected.stream].label}
                  </span>
                </div>
                <h3 className="mt-2 truncate font-rox text-[17px] font-semibold text-ink">
                  {selected.actionLabel}
                </h3>
                <p className="mt-0.5 font-mono text-[11.5px] text-ink/60">
                  {selected.type} ·{" "}
                  {new Date(selected.occurredAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setSelected(null)}
                className="btn btn-quiet size-8 px-0"
              >
                <XIcon className="size-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-[13px]">
              <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-y-2.5 rounded-lg border border-ink/12 bg-paper/40 p-3.5">
                <dt className="text-ink/55">Actor</dt>
                <dd className="font-medium text-ink">{selected.actor}</dd>
                <dt className="text-ink/55">Source</dt>
                <dd className="capitalize text-ink">{selected.source}</dd>
                <dt className="text-ink/55">Target</dt>
                <dd className="break-all text-ink">
                  {selected.target ?? "Account"}
                </dd>
                <dt className="text-ink/55">Summary</dt>
                <dd className="text-ink">{selected.detail}</dd>
                {selected.seq !== null && (
                  <>
                    <dt className="text-ink/55">Chain seq</dt>
                    <dd className="font-mono text-ink">#{selected.seq}</dd>
                  </>
                )}
                {selected.hash && (
                  <>
                    <dt className="text-ink/55">SHA-256</dt>
                    <dd className="break-all font-mono text-[11.5px] text-ink">
                      {selected.hash}
                    </dd>
                  </>
                )}
                {selected.prevHash && (
                  <>
                    <dt className="text-ink/55">Prev hash</dt>
                    <dd className="break-all font-mono text-[11.5px] text-ink/70">
                      {selected.prevHash}
                    </dd>
                  </>
                )}
              </dl>

              {(selected.runId || selected.sessionId) && (
                <div className="flex flex-wrap gap-2">
                  {selected.runId && (
                    <button
                      type="button"
                      onClick={() => {
                        const id = selected.runId;
                        setSelected(null);
                        if (id) openRun(id);
                      }}
                      className="btn btn-secondary"
                    >
                      Open pipeline run
                      <ChevronRightIcon className="size-3.5" />
                    </button>
                  )}
                  {selected.sessionId && (
                    <Link
                      href={`/home?chat=${encodeURIComponent(selected.sessionId)}`}
                      onClick={() => setSelected(null)}
                      className="btn btn-secondary"
                    >
                      Open chat thread
                      <ChevronRightIcon className="size-3.5" />
                    </Link>
                  )}
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <h4 className="text-[12px] font-semibold text-ink/70 uppercase tracking-wide">
                    Redacted payload
                  </h4>
                  <button
                    type="button"
                    onClick={() => void copyPayload(selected)}
                    className="btn btn-quiet h-7 px-2 text-[12px]"
                  >
                    {copied ? (
                      <>
                        <CheckIcon className="size-3.5 text-green-700" />
                        Copied
                      </>
                    ) : (
                      <>
                        <CopyIcon className="size-3.5" />
                        Copy JSON
                      </>
                    )}
                  </button>
                </div>
                <pre className="max-h-96 overflow-auto rounded-lg border border-ink/15 bg-paper/60 p-3 font-mono text-[12px] leading-relaxed text-ink">
                  {JSON.stringify(selected.data, null, 2)}
                </pre>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

function SortHead({
  label,
  on,
  onClick,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1 hover:text-ink ${on ? "text-ink" : ""}`}
    >
      {label}
      <ChevronsUpDownIcon className="size-3" />
    </button>
  );
}
