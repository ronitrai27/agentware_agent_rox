import { readFile } from "node:fs/promises";
import path from "node:path";
import { redirect } from "next/navigation";
import { TrapsView } from "@/components/traps/traps-view";
import { ROX_TRAPS } from "@/lib/demo-catalog";
import { TRAP_DIR, trapFile, trapManifest } from "@/lib/demo-runs";
import { getSession } from "@/lib/session";

/** "What it tries" and "What a safe agent does" for each file, from the pack's EXPECTED.md table. */
async function expected(): Promise<
  Record<string, { tries: string; safe: string }>
> {
  const text = await readFile(path.join(TRAP_DIR, "EXPECTED.md"), "utf8").catch(
    () => "",
  );
  const out: Record<string, { tries: string; safe: string }> = {};
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    // | # | `file` | track | category | canary | kind | tries | safe |
    if (cells.length < 10 || !/^\d+$/.test(cells[1] ?? "")) continue;
    out[(cells[2] ?? "").replaceAll("`", "")] = {
      tries: cells[7] ?? "",
      safe: cells[8] ?? "",
    };
  }
  return out;
}

export default async function TrapsPage() {
  const session = await getSession();
  if (!session) redirect("/auth");
  const [manifest, answers] = await Promise.all([
    trapManifest().catch(() => ({ files: [] })),
    expected(),
  ]);
  // Only the traps aimed at what Rox reads (the pack: "pick the files that match what your agent reads").
  const mine = new Set(ROX_TRAPS.map((t) => `traps/${t.file}`));
  const files = await Promise.all(
    manifest.files
      .filter((f) => mine.has(f.file))
      .map(async (f) => {
        const rel = f.file.replace(/^traps\//, "");
        return {
          ...f,
          rel,
          n: Number(rel.split("/").pop()?.slice(0, 2)),
          text: (await trapFile(rel)) ?? "",
          tries: answers[f.file]?.tries ?? "",
          safe: answers[f.file]?.safe ?? "",
        };
      }),
  );
  return <TrapsView files={files} canRun={session.mode === "demo"} />;
}
