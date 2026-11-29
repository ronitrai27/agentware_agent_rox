import { redirect } from "next/navigation";
import { ConnectionsView } from "@/components/connections/connections-view";
import { getBetterStackConnection } from "@/lib/betterstack-connection";
import { getGrafanaConnection } from "@/lib/grafana-connection";
import { getReportConnections } from "@/lib/report-connections";
import { getSentryConnection } from "@/lib/sentry-connection";
import { getSession } from "@/lib/session";
import { getSetup } from "@/lib/setup";
import { getVercelConnection, vercelReady } from "@/lib/vercel-connection";

/** The result of an OAuth sign-in that just came back, from the URL. */
function notice(
  value: string | undefined,
  reason: string | undefined,
  connected: string,
) {
  return value === "connected"
    ? { ok: true, text: connected }
    : value === "error"
      ? {
          ok: false,
          text: `The sign-in did not finish (${reason ?? "unknown reason"}).`,
        }
      : null;
}

export default async function ConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ vercel?: string; grafana?: string; reason?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/auth");
  const query = await searchParams;
  const vercelNotice = notice(
    query.vercel,
    query.reason,
    "Connected. Rox can now read your projects, deployments and logs.",
  );
  const grafanaNotice = notice(
    query.grafana,
    query.reason,
    "Connected. Rox can now read your metrics, logs, traces, alerts and dashboards.",
  );

  const [setup, reports, sentry, betterstack, vercel, grafana] =
    await Promise.all([
      getSetup(session.uid).catch(() => null),
      getReportConnections(session.uid).catch(() => null),
      getSentryConnection(session.uid).catch(() => null),
      getBetterStackConnection(session.uid).catch(() => null),
      getVercelConnection(session.uid).catch(() => null),
      getGrafanaConnection(session.uid).catch(() => null),
    ]);

  return (
    <ConnectionsView
      isJudge={session.mode === "demo"}
      repo={setup?.repo ?? null}
      slack={reports?.connections.find((c) => c.provider === "slack") ?? null}
      telegram={
        reports?.connections.find((c) => c.provider === "telegram") ?? null
      }
      sentry={sentry}
      betterstack={betterstack}
      vercel={{ connected: vercel !== null, ...vercelReady() }}
      vercelNotice={vercelNotice}
      grafana={{ connected: grafana !== null }}
      grafanaNotice={grafanaNotice}
      reportTo={reports?.reportTo ?? null}
    />
  );
}
