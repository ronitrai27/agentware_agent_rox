import { redirect } from "next/navigation";
import { EnvVariables } from "@/components/settings/env-variables";
import { SettingsView } from "@/components/settings/settings-view";
import { Workspace } from "@/components/settings/workspace";
import { getAgentConfig } from "@/lib/agent-config-store";
import { getBetterStackConnection } from "@/lib/betterstack-connection";
import { getReportConnections } from "@/lib/report-connections";
import { getSentryConnection, getTriggers } from "@/lib/sentry-connection";
import { getSession } from "@/lib/session";
import { getSetup } from "@/lib/setup";

export default async function SettingsPage() {
  const session = await getSession();
  if (!session) redirect("/auth");
  const [setup, agent, triggers, sentry, betterstack, reports] =
    await Promise.all([
      getSetup(session.uid).catch(() => null),
      getAgentConfig(session.uid).catch(() => null),
      getTriggers(session.uid).catch(() => null),
      getSentryConnection(session.uid).catch(() => null),
      getBetterStackConnection(session.uid).catch(() => null),
      getReportConnections(session.uid).catch(() => null),
    ]);
  // Which apps can wake Rox: GitHub always (the user signed in with it), the rest once connected.
  const connected = [
    "github",
    ...(sentry ? ["sentry"] : []),
    ...(betterstack ? ["betterstack"] : []),
  ];
  if (!setup)
    return (
      <p className="text-[15px] text-ink-soft">
        Rox could not reach its database. Start it, then reload this page.
      </p>
    );

  return (
    <SettingsView
      initial={agent?.config ?? null}
      maxRunCostUsd={agent?.maxRunCostUsd ?? 0}
      workspace={<Workspace setup={setup} />}
      keys={<EnvVariables setup={setup} />}
      triggers={triggers}
      connected={connected}
      reportTo={reports?.reportTo ?? null}
      reportConnected={reports?.connections.map((c) => c.provider) ?? []}
    />
  );
}
