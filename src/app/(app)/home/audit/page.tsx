import { redirect } from "next/navigation";
import { AuditTable } from "@/components/audit/audit-table";
import { listAuditEntries } from "@/lib/audit";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AuditPage() {
  const session = await getSession();
  if (!session) redirect("/auth");
  const snapshot = await listAuditEntries(session.uid).catch(() => null);
  if (!snapshot)
    return (
      <p className="text-[15px] text-ink-soft">
        Rox could not reach its database. Start it, then reload this page.
      </p>
    );
  return (
    <AuditTable
      initialEntries={snapshot.entries}
      initialChain={snapshot.chain}
    />
  );
}
