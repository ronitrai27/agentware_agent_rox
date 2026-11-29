// Tools about the apps Rox can listen to or report to. Every status here is real: GitHub and Sentry
// from the setup, Slack from the user's saved connection plus a live check of the bot token. Nothing is
// guessed; a failed check says exactly what failed.
import { z } from "zod";
import { DEMO_REPO } from "../../../src/lib/models";
import { TRIGGER_PROVIDERS } from "../../../src/lib/triggers";
import { slackFromEnv } from "../integrations/slack";
import { defineTool } from "./define";
import { requireSetup } from "./shared";

type Status = "connected" | "test_mode" | "not_connected" | "error";

type Connection = {
  id: string;
  name: string;
  status: Status;
  detail: string;
  gives?: string;
  canBeConnectedNow: boolean;
  /** Where the user connects it. */
  connectAt?: string;
  note?: string;
};

const SLACK_GIVES =
  "Rox's report after every run: what failed, the cause, the fix and the pull request";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const connectionsList = defineTool({
  name: "connections_list",
  group: "connections",
  description:
    "Reads, right now, everything about the apps around Rox in one call: each connection (GitHub, Slack, Sentry, Better Stack, Vercel, Grafana; Telegram only when saved) as connected, not connected, or an error with the exact reason (Slack is also checked live), " +
    "with `queryWith` naming the tool that reads that app's data (integration_query for Sentry, Better Stack, Vercel and Grafana), " +
    "AND the triggers the user turned on in Settings > Workflow for every app (what wakes Rox: a PR against main, a failed CI check, a new Sentry issue, ...), with whether each can actually fire. " +
    "Call it every time the user asks what Rox is connected to, what wakes Rox, which triggers are on, or what Rox can see or do. The user can change these at any moment, so never answer from an earlier call. " +
    "It only reads. To change a connection the user goes to Connections (/home/connections); to change triggers, Settings > Workflow (/home/settings). Say so when they want to change something.",
  input: z.object({}),
  risk: "read",
  timeoutMs: 10_000,
  title: () => "Read the connections and triggers",
  async run(_input, ctx) {
    const setup = await requireSetup(ctx);
    const user = await ctx.store.getUser(ctx.userId);
    const isDemo = Boolean(user?.isDemo) || setup.repo === DEMO_REPO;

    const github: Connection = {
      id: "github",
      name: "GitHub",
      canBeConnectedNow: true,
      ...(isDemo
        ? {
            status: "test_mode",
            detail:
              "Quick Judge Mode uses the bundled demo app and simulates GitHub.",
          }
        : setup.installationId !== null && setup.repo
          ? {
              status: "connected",
              detail: `Rox GitHub App installed; working on ${setup.repo} with read access to code, pull requests and checks.`,
            }
          : {
              status: "not_connected",
              detail:
                "The Rox GitHub App is not linked to the chosen repository.",
              connectAt: "/home",
            }),
    };

    const { connections: saved, reportTo } =
      await ctx.store.getReportConnections(ctx.userId);
    const slackRow = saved.find((c) => c.provider === "slack");
    let slack: Connection;
    if (!slackRow) {
      slack = {
        id: "slack",
        name: "Slack",
        status: "not_connected",
        detail: "Not connected.",
        gives: SLACK_GIVES,
        canBeConnectedNow: true,
        connectAt: "/home/connections",
      };
    } else {
      const where = `${slackRow.workspace ?? "the workspace"}, channel #${slackRow.channelName ?? slackRow.channelId}`;
      const reports =
        reportTo === "slack"
          ? " Final reports go here."
          : " Final reports are not sent here (another app is chosen).";
      const client = slackFromEnv();
      if (!client)
        slack = {
          id: "slack",
          name: "Slack",
          status: "error",
          detail: `Connected to ${where}, but the server has no SLACK_BOT_TOKEN, so nothing can be posted.`,
          gives: SLACK_GIVES,
          canBeConnectedNow: true,
          connectAt: "/home/connections",
        };
      else
        try {
          // Inside the tool's own 5 s limit, and stopped with the run.
          const auth = await client.authTest(
            AbortSignal.any([ctx.signal, AbortSignal.timeout(4_000)]),
          );
          slack = {
            id: "slack",
            name: "Slack",
            status: "connected",
            detail: `Connected to ${where} as @${auth.user}; the bot token works.${reports}`,
            gives: SLACK_GIVES,
            canBeConnectedNow: true,
          };
        } catch (error) {
          slack = {
            id: "slack",
            name: "Slack",
            status: "error",
            detail: `Saved as connected to ${where}, but Slack refused the check: ${message(error)}`,
            gives: SLACK_GIVES,
            canBeConnectedNow: true,
            connectAt: "/home/connections",
          };
        }
    }

    // Read from the database on every call, so a connect or disconnect shows at once.
    const SENTRY_GIVES =
      "wakes Rox on a new issue, an error spike or a regression, with the stack trace";
    const sentryOn = (setup.triggers ?? []).filter((t) =>
      t.startsWith("sentry:"),
    );
    const sentry: Connection = setup.sentry
      ? {
          id: "sentry",
          name: "Sentry",
          status: "connected",
          detail: `Connected to project ${setup.sentry.project} in ${setup.sentry.org}. Triggers on: ${sentryOn.length ? sentryOn.map((t) => t.replace("sentry:", "")).join(", ") : "none (turn them on in Settings > Workflow)"}.`,
          gives: SENTRY_GIVES,
          canBeConnectedNow: true,
        }
      : {
          id: "sentry",
          name: "Sentry",
          status: "not_connected",
          detail: "Not connected.",
          gives: SENTRY_GIVES,
          canBeConnectedNow: true,
          connectAt: "/home/connections",
        };

    // Apps Rox QUERIES through their MCP servers (integration_query). Connected means Rox can ask them now.
    const QUERY = "integration_query";
    const betterstack: Connection & { queryWith?: string } = setup.betterstack
      ? {
          id: "betterstack",
          name: "Better Stack",
          status: "connected",
          detail: `Connected to ${setup.betterstack.kind} "${setup.betterstack.name}". Rox can read monitors, heartbeats, incidents, on-call and logs now.`,
          gives:
            "wakes Rox when a monitor or heartbeat goes down; answers questions about uptime, incidents and logs",
          canBeConnectedNow: true,
          queryWith: QUERY,
        }
      : {
          id: "betterstack",
          name: "Better Stack",
          status: "not_connected",
          detail: "Not connected.",
          canBeConnectedNow: true,
          connectAt: "/home/connections",
        };
    const vercelRow = await ctx.store.getMcpOAuth(ctx.userId, "vercel");
    const vercel: Connection & { queryWith?: string } = vercelRow
      ? {
          id: "vercel",
          name: "Vercel",
          status: "connected",
          detail:
            "Signed in to Vercel (OAuth). Rox can read projects, deployments, build logs and runtime errors and logs now. Vercel triggers (deploy webhooks) are not built yet, so Vercel does not wake Rox.",
          gives:
            "answers questions about projects, deployments, build logs and runtime errors",
          canBeConnectedNow: true,
          queryWith: QUERY,
        }
      : {
          id: "vercel",
          name: "Vercel",
          status: "not_connected",
          detail: "Not connected.",
          canBeConnectedNow: true,
          connectAt: "/home/connections",
        };
    const grafanaRow = await ctx.store.getMcpOAuth(ctx.userId, "grafana");
    const grafana: Connection & { queryWith?: string } = grafanaRow
      ? {
          id: "grafana",
          name: "Grafana",
          status: "connected",
          detail:
            "Signed in to Grafana Cloud (OAuth, read and query scopes only). Rox can read metrics (PromQL), logs (LogQL), traces, alert rules, incidents and dashboards now. Grafana alert webhooks are not built yet, so Grafana does not wake Rox.",
          gives:
            "answers questions about metrics, logs, traces, alerts, incidents and dashboards",
          canBeConnectedNow: true,
          queryWith: QUERY,
        }
      : {
          id: "grafana",
          name: "Grafana",
          status: "not_connected",
          detail: "Not connected.",
          canBeConnectedNow: true,
          connectAt: "/home/connections",
        };
    if (sentry.status === "connected")
      Object.assign(sentry, {
        queryWith: QUERY,
        detail: `${sentry.detail} Rox can read its issues, events, traces and releases now.`,
      });

    // Telegram: it appears once the user linked a chat (Connections > Telegram).
    const tg = saved.find((c) => c.provider === "telegram");
    const telegram: Connection[] = tg
      ? [
          {
            id: "telegram",
            name: "Telegram",
            status: "connected",
            detail: `Run reports can go to the Telegram chat ${tg.channelName ?? tg.channelId}${reportTo === "telegram" ? " (chosen for reports)" : " (not chosen for reports; Slack or none is)"}.`,
            canBeConnectedNow: false,
          },
        ]
      : [];

    const connections = [
      github,
      slack,
      sentry,
      betterstack,
      vercel,
      grafana,
      ...telegram,
    ];

    // What wakes Rox. A trigger only fires when its app is connected and its webhook is built.
    const on = new Set(setup.triggers ?? []);
    const live: Record<string, boolean> = {
      github: github.status === "connected",
      sentry: sentry.status === "connected",
      betterstack: betterstack.status === "connected",
    };
    const triggers = TRIGGER_PROVIDERS.map((provider) => {
      const turnedOn = provider.triggers.filter((t) => on.has(t.id));
      const canFire = live[provider.id] ?? false;
      return {
        app: provider.name,
        on: turnedOn.map((t) => ({ id: t.id, label: t.label, does: t.detail })),
        off: provider.triggers.filter((t) => !on.has(t.id)).map((t) => t.label),
        canFire,
        ...(turnedOn.length > 0 && !canFire
          ? {
              note:
                provider.id in live
                  ? `${provider.name} is not connected, so these triggers cannot wake Rox yet.`
                  : `Rox cannot receive ${provider.name} events yet (not built), so these triggers do nothing for now.`,
            }
          : {}),
      };
    });

    return {
      connections,
      reportTo,
      triggers,
      triggersOn: triggers.reduce((n, t) => n + t.on.length, 0),
      editAt: {
        connections: "/home/connections",
        triggers: "/home/settings (Settings > Workflow)",
      },
    };
  },
  summarize(output) {
    const list = (output as { connections: { status: Status }[] }).connections;
    const connected = list.filter((c) => c.status === "connected").length;
    const errors = list.filter((c) => c.status === "error").length;
    const on = (output as { triggersOn?: number }).triggersOn ?? 0;
    return `${connected} of ${list.length} connected${errors ? `, ${errors} with an error` : ""} Â· ${on} ${on === 1 ? "trigger" : "triggers"} on`;
  },
});
