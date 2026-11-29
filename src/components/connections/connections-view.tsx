"use client";

import {
  ArrowLeftRightIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
} from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { BetterStackConnection } from "@/lib/betterstack-connection";
import type {
  ReportConnection,
  ReportProvider,
} from "@/lib/report-connections";
import type { SentryConnection } from "@/lib/sentry-connection";
import { BetterStackDialog } from "./betterstack-dialog";
import { SentryDialog } from "./sentry-dialog";
import { SLACK_CAPABILITIES, SlackDialog } from "./slack-dialog";
import { TelegramDialog } from "./telegram-dialog";

type Category = "Observability" | "Deploys & Cloud" | "Workflow";

type Connector = {
  id: string;
  name: string;
  src: string;
  dark?: boolean;
  fill?: boolean;
  recommended?: boolean;
  category: Category;
  description: string;
  scopes: string[];
};

const CONNECTORS: Connector[] = [
  {
    id: "github",
    name: "GitHub",
    src: "/github-dark.svg",
    dark: true,
    category: "Deploys & Cloud",
    description:
      "Read repository code and failing CI checks, then open verified pull requests on an isolated branch.",
    scopes: [
      "Contents & pull requests",
      "Check runs & logs",
      "Push awd/* branches",
    ],
  },
  {
    id: "slack",
    name: "Slack",
    src: "/slack.png",
    recommended: true,
    category: "Workflow",
    description:
      "Rox reports in your channel after every run: what failed, the root cause, the fix and the pull request.",
    scopes: SLACK_CAPABILITIES,
  },
  {
    id: "sentry",
    name: "Sentry",
    src: "/sentry.svg",
    dark: true,
    recommended: true,
    category: "Observability",
    description:
      "Wake Rox on new unhandled exceptions with full stack traces, breadcrumbs, and release context.",
    scopes: ["Issue & regression webhooks", "Stack traces", "Release health"],
  },
  {
    id: "grafana",
    name: "Grafana",
    src: "/grafana.svg",
    recommended: true,
    category: "Observability",
    description:
      "Correlate latency spikes, error-rate burn, and dashboard alerts with recent code changes.",
    scopes: [
      "Alerting webhooks",
      "Panel & PromQL snapshots",
      "SLO annotations",
    ],
  },
  {
    id: "vercel",
    name: "Vercel",
    src: "/vercel.png",
    dark: true,
    recommended: true,
    category: "Deploys & Cloud",
    description:
      "Monitor production and preview deployments, build logs, and edge runtime failures automatically.",
    scopes: ["Deployment webhooks", "Build & function logs", "Preview URLs"],
  },
  {
    id: "linear",
    name: "Linear",
    src: "/linear.png",
    dark: true,
    category: "Workflow",
    description:
      "Link incidents to engineering issues, attach reproduction diffs, and sync triage status.",
    scopes: ["Create & link issues", "Status sync", "Incident comments"],
  },
  {
    id: "betterstack",
    name: "Better Stack",
    src: "/beter-stack.svg",
    fill: true,
    category: "Observability",
    description:
      "Trigger investigations when uptime monitors fail, heartbeats miss, or log anomalies spike.",
    scopes: ["Uptime incident webhooks", "Heartbeat checks", "Log tailing"],
  },
  {
    id: "posthog",
    name: "PostHog",
    src: "/posthog.svg",
    category: "Observability",
    description:
      "Detect conversion drops, rage clicks, and client-side error spikes right after a release.",
    scopes: ["Trend & funnel alerts", "Error events", "Feature flag state"],
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    src: "/cloudflare-color.png",
    category: "Deploys & Cloud",
    description:
      "Inspect 5xx origin spikes, Worker exceptions, and WAF anomalies across edge routes.",
    scopes: ["Worker tail logs", "Origin 5xx alerts", "Route & DNS health"],
  },
  {
    id: "aws",
    name: "AWS",
    src: "/aws-color.png",
    dark: true,
    category: "Deploys & Cloud",
    description:
      "Read CloudWatch alarms, container health events, and read-only ECS or Lambda telemetry.",
    scopes: ["CloudWatch alarms", "Log group queries", "Service health"],
  },
  {
    id: "notion",
    name: "Notion",
    src: "/Notion-logo.png",
    category: "Workflow",
    description:
      "Reference service runbooks during diagnosis and draft structured postmortem pages.",
    scopes: ["Read team runbooks", "Draft postmortems", "Architecture docs"],
  },
  {
    id: "telegram",
    name: "Telegram",
    src: "/telegram.jpeg",
    fill: true,
    category: "Workflow",
    description:
      "Receive instant incident alerts, root-cause summaries, and verified pull request links in Telegram.",
    scopes: ["Incident alerts", "Run summaries", "PR & verification links"],
  },
];

/** How each app talks to Rox: Webhook (wakes the pipeline), MCP (answers chat questions), or Soon. */
const BADGES: Record<string, string[]> = {
  github: ["Webhook"],
  slack: ["Webhook"],
  sentry: ["Webhook", "MCP"],
  betterstack: ["Webhook", "MCP"],
  vercel: ["MCP"],
  grafana: ["Webhook", "MCP"],
  aws: ["MCP"],
  telegram: ["Webhook"],
  cloudflare: ["Soon"],
  notion: ["Soon"],
  linear: ["Soon"],
  posthog: ["Soon"],
};

function ConnectorTile({
  src,
  dark,
  fill,
  size = "md",
}: {
  src: string;
  dark?: boolean;
  fill?: boolean;
  size?: "sm" | "md";
}) {
  const box = size === "sm" ? "size-9 rounded" : "size-10 rounded";
  const img = size === "sm" ? 18 : 22;

  return (
    <span
      className={`grid shrink-0 place-items-center overflow-hidden ${box} ${
        dark
          ? "bg-ink"
          : fill
            ? "border border-ink/20 bg-white"
            : "border border-ink/20 bg-paper"
      }`}
    >
      <Image
        src={src}
        alt=""
        width={img * 2}
        height={img * 2}
        unoptimized
        className={
          fill ? "size-full object-cover" : "size-[56%] object-contain"
        }
      />
    </span>
  );
}

export function ConnectionsView({
  isJudge = false,
  repo: _repo,
  slack,
  telegram,
  sentry,
  betterstack,
  vercel,
  vercelNotice,
  grafana,
  grafanaNotice,
  reportTo: _reportTo,
}: {
  isJudge?: boolean;
  repo: string | null;
  slack: ReportConnection | null;
  telegram: ReportConnection | null;
  sentry: SentryConnection | null;
  betterstack: BetterStackConnection | null;
  /** Vercel signs in with OAuth (no .env token): connected when Rox holds its tokens. */
  vercel: { connected: boolean; ready: boolean; error: string | null };
  /** The result of a Vercel sign-in that just came back, from the URL. */
  vercelNotice: { ok: boolean; text: string } | null;
  /** Grafana Cloud signs in with OAuth too (read scopes only). */
  grafana: { connected: boolean };
  grafanaNotice: { ok: boolean; text: string } | null;
  reportTo: ReportProvider | null;
}) {
  const router = useRouter();
  const [slackOpen, setSlackOpen] = useState(false);
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [sentryOpen, setSentryOpen] = useState(false);
  const [betterstackOpen, setBetterstackOpen] = useState(false);
  // Every state comes from the server. GitHub is connected: the user signed in with it.
  const enabled: Record<string, boolean> = {
    github: true,
    slack: slack !== null,
    telegram: telegram !== null,
    sentry: sentry !== null,
    betterstack: betterstack !== null,
    vercel: vercel.connected,
    grafana: grafana.connected,
  };

  // Grafana: Connect goes through Grafana Cloud's sign-in; Connected offers to forget the tokens.
  const toggleGrafana = async () => {
    if (!grafana.connected) {
      window.location.href = "/api/connections/grafana/start";
      return;
    }
    if (
      !window.confirm(
        "Disconnect Grafana? Rox will stop reading your metrics, logs and alerts.",
      )
    )
      return;
    await fetch("/api/connections/grafana", { method: "DELETE" });
    router.refresh();
  };

  // Vercel: Connect goes through Vercel's own sign-in; Connected offers to forget the tokens.
  const toggleVercel = async () => {
    if (!vercel.connected) {
      window.location.href = "/api/connections/vercel/start";
      return;
    }
    if (
      !window.confirm(
        "Disconnect Vercel? Rox will stop reading your deployments and logs.",
      )
    )
      return;
    await fetch("/api/connections/vercel", { method: "DELETE" });
    router.refresh();
  };

  // Only apps with a real connect flow open a dialog; the rest have nothing to connect yet.
  const toggle = (id: string) =>
    id === "slack"
      ? setSlackOpen(true)
      : id === "telegram"
        ? setTelegramOpen(true)
        : id === "sentry"
          ? setSentryOpen(true)
          : id === "betterstack"
            ? setBetterstackOpen(true)
            : id === "vercel"
              ? void toggleVercel()
              : id === "grafana"
                ? void toggleGrafana()
                : undefined;

  const _activeCount = Object.values(enabled).filter(Boolean).length;

  return (
    <div className="-mx-4 -my-8 sm:-mx-6 sm:-my-12 flex min-h-[calc(100svh-3.5rem)] flex-col bg-paper/60">
      {/* Page header */}
      <div className="border-b border-ink/20 bg-linear-to-r from-paper to-green-900/40 px-6 py-8 sm:px-12">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-rox text-[26px] font-semibold leading-tight tracking-tight text-ink">
              Connections
            </h2>
            <p className="mt-1.5 text-[14px] text-ink">
              Connect observability, deployments, and team tools to Rox.
            </p>
          </div>
        </div>
      </div>

      <div className="w-full flex-1 px-6 py-8 sm:px-12">
        {(vercelNotice ||
          (!vercel.connected && !vercel.ready && vercel.error)) && (
          <p
            role={vercelNotice?.ok ? "status" : "alert"}
            className={`mb-4 rounded-sm border px-4 py-2.5 text-[13px] ${
              vercelNotice?.ok
                ? "border-green-800/30 bg-white text-ink"
                : "border-destructive/30 bg-destructive/5 text-destructive"
            }`}
          >
            Vercel: {vercelNotice?.text ?? vercel.error}
          </p>
        )}
        {grafanaNotice && (
          <p
            role={grafanaNotice.ok ? "status" : "alert"}
            className={`mb-4 rounded-sm border px-4 py-2.5 text-[13px] ${
              grafanaNotice.ok
                ? "border-green-800/30 bg-white text-ink"
                : "border-destructive/30 bg-destructive/5 text-destructive"
            }`}
          >
            Grafana: {grafanaNotice.text}
          </p>
        )}
        <div className="mt-3 mb-10 grid gap-4 lg:grid-cols-2">
          {/* Collection 1: Incident triggers */}
          <div className="flex items-center justify-between gap-6 overflow-hidden rounded-sm border border-ink/20 bg-white p-6">
            <div className="min-w-0">
              <h3 className="font-rox text-[17px] font-semibold leading-snug text-ink">
                Automated incident triggers
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">
                Wake Rox the moment an exception spikes, a deployment fails, or
                Grafana crosses an alert threshold.
              </p>
              <a
                href="#all-connectors"
                className="focusable mt-4 inline-flex items-center gap-1.5 rounded text-[13px] font-semibold text-ink transition-colors hover:text-green-800"
              >
                View apps
                <ArrowRightIcon aria-hidden="true" className="size-3.5" />
              </a>
            </div>

            {/* Minimal workflow diagram */}
            <div
              aria-hidden="true"
              className="hidden shrink-0 items-center gap-2 sm:flex"
            >
              <div className="grid size-10 place-items-center rounded-sm border border-ink/25 bg-ink text-xs font-bold tracking-tight text-white shadow-2xs">
                ROX
              </div>
              <svg
                aria-hidden="true"
                viewBox="0 0 44 108"
                fill="none"
                className="h-[108px] w-11 text-ink/30"
              >
                <path
                  d="M2 54h14m0 0V18c0-3.3 2.7-6 6-6h18M16 54h24M16 54v36c0 3.3 2.7 6 6 6h18"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
                <path
                  d="m36 8 4 4-4 4m0 34 4 4-4 4m0 34 4 4-4 4"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <div className="flex flex-col gap-2">
                <ConnectorTile src="/sentry.svg" dark size="sm" />
                <ConnectorTile src="/grafana.svg" size="sm" />
                <ConnectorTile src="/vercel.png" dark size="sm" />
              </div>
            </div>
          </div>

          {/* Collection 2: Ship & notify */}
          <div className="flex items-center justify-between gap-6 overflow-hidden rounded-sm border border-ink/20 bg-linear-to-br from-paper via-white to-green-900/15 p-6">
            <div className="min-w-0">
              <h3 className="font-rox text-[17px] font-semibold leading-snug text-ink">
                Ship verified fixes to your team
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">
                Open draft pull requests with sandbox proof, link Linear issues,
                and keep human merge control in Slack.
              </p>
              <a
                href="#all-connectors"
                className="focusable mt-4 inline-flex items-center gap-1.5 rounded text-[13px] font-semibold text-ink transition-colors hover:text-green-800"
              >
                View apps
                <ArrowRightIcon aria-hidden="true" className="size-3.5" />
              </a>
            </div>

            {/* Minimal preview card with floating tile */}
            <div
              aria-hidden="true"
              className="relative hidden shrink-0 pl-6 pt-3 sm:block"
            >
              <div className="absolute left-0 top-0 z-10 rounded-lg border border-ink/20 bg-white p-1 shadow-2xs">
                <ConnectorTile src="/slack.png" size="sm" />
              </div>
              <div className="w-52 rounded-xl border border-ink/20 bg-white p-3 pl-6 shadow-2xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-ink">
                    Fix ready · PR #42
                  </span>
                  <CheckCircle2Icon className="size-3.5 text-[#2f7d4f]" />
                </div>
                <div className="mt-2 space-y-1.5">
                  <div className="rounded border border-ink/15 bg-paper px-2 py-1 text-[10.5px] font-medium text-ink">
                    18 / 18 sandbox gates passed
                  </div>
                  <div className="rounded border border-green-800/25 bg-green-800/8 px-2 py-1 text-[10.5px] font-medium text-green-900">
                    Awaiting human merge
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <ul
          aria-label="Connectors"
          className="mt-3 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3"
        >
          {[...CONNECTORS]
            // "Soon" apps go last.
            .sort(
              (a, b) =>
                Number(BADGES[a.id]?.includes("Soon") ?? false) -
                Number(BADGES[b.id]?.includes("Soon") ?? false),
            )
            .map((item) => {
              const isOn = Boolean(enabled[item.id]);
              return (
                <li
                  key={item.id}
                  className="flex flex-col justify-between rounded border border-ink/20 bg-white transition-colors hover:border-ink/35"
                >
                  <div className="p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <ConnectorTile
                          src={item.src}
                          dark={item.dark}
                          fill={item.fill}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="font-rox text-[15px] font-semibold leading-tight text-ink">
                              {item.name}
                            </h4>
                            {item.recommended && (
                              <span className="inline-flex items-center rounded-full border border-green-800/25 bg-paper px-2 py-0.5 text-[11px] font-medium leading-none text-black">
                                Recommended
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11.5px] text-ink-muted">
                            {item.category}
                          </p>
                        </div>
                      </div>
                    </div>

                    <p className="mt-3.5 line-clamp-2 text-[13px] leading-relaxed text-ink-soft">
                      {item.description}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-ink/18 bg-paper/45 px-5 py-2.5">
                    {isJudge ? (
                      <span className="inline-flex h-7 items-center gap-1.5 rounded border border-green-800/25 bg-green-800/8 px-2.5 text-[12px] font-medium text-green-900">
                        <ArrowLeftRightIcon
                          aria-hidden="true"
                          className="size-3.5 opacity-75"
                        />
                        Demo mode
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => toggle(item.id)}
                        className={`focusable inline-flex h-7 items-center gap-1.5 rounded border px-2.5 text-[12px] font-medium transition-colors ${
                          isOn
                            ? "border bg-black text-white"
                            : "border-ink/25 bg-white text-ink hover:bg-paper"
                        }`}
                      >
                        <ArrowLeftRightIcon
                          aria-hidden="true"
                          className="size-3.5 opacity-75"
                        />
                        {isOn ? "Connected" : "Connect"}
                      </button>
                    )}
                    <div className="flex items-center gap-1.5">
                      {(BADGES[item.id] ?? []).map((b) => (
                        <span
                          key={b}
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none ${
                            b === "Soon"
                              ? "border-ink/15 bg-paper text-ink-muted"
                              : "border-ink/25 bg-white text-ink"
                          }`}
                        >
                          {b}
                        </span>
                      ))}
                    </div>
                  </div>
                </li>
              );
            })}
        </ul>
      </div>

      {slackOpen && (
        <SlackDialog connection={slack} onClose={() => setSlackOpen(false)} />
      )}
      {telegramOpen && (
        <TelegramDialog
          connection={telegram}
          onClose={() => setTelegramOpen(false)}
        />
      )}
      {sentryOpen && (
        <SentryDialog
          connection={sentry}
          onClose={() => setSentryOpen(false)}
        />
      )}
      {betterstackOpen && (
        <BetterStackDialog
          connection={betterstack}
          onClose={() => setBetterstackOpen(false)}
        />
      )}
    </div>
  );
}
