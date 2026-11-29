"use client";

import {
  ActivityIcon,
  BugIcon,
  CircleXIcon,
  ClipboardListIcon,
  GitPullRequestIcon,
  SearchCheckIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import type { DemoRunId } from "@/lib/demo-catalog";
import { startDemoRun } from "@/lib/demo-client";

/**
 * Multi-step questions that use several of Rox's tools together (plan or queue, parallel app
 * questions, runs and the repository). Clicking one fills the box; the person edits and sends.
 */
export const SUGGESTIONS: { label: string; icon: ReactNode; text: string }[] = [
  {
    label: "Morning on-call digest",
    icon: <ClipboardListIcon aria-hidden="true" />,
    text: "Give me a morning handoff: (1) any runs still live or failed in the last 24h, (2) open PRs Rox created or merged today, (3) unresolved Sentry spikes since yesterday, and (4) any triggers that are turned on in settings but can't actually fire.",
  },
  {
    label: "Pipeline failure forensics",
    icon: <SearchCheckIcon aria-hidden="true" />,
    text: "Run #X gave up on fixing PR #19. Read its steps, check the current GitHub checks on PR #19, and tell me why Rox stopped and what manual step I should take.",
  },
  {
    label: "Cross-stack outage correlation",
    icon: <ActivityIcon aria-hidden="true" />,
    text: "Something started failing 15 minutes ago. Check Sentry, Better Stack, and Rox's recent runs to tell me whether this is a code bug or an external dependency, and whether Rox already opened a fix PR.",
  },
  {
    label: "Pre-release risk audit",
    icon: <ShieldCheckIcon aria-hidden="true" />,
    text: "Before I merge main to prod, check default branch CI status, any unmerged Rox PRs, Vercel's latest preview/prod runtime errors, and Better Stack monitor uptime over the last 7 days.",
  },
];

/** Quick Judge Mode: chips that start real demo runs, open the trap packs, or ask about a run. */
const JUDGE: {
  label: string;
  icon: ReactNode;
  title: string;
  run?: DemoRunId;
  href?: string;
  text?: string;
}[] = [
  {
    label: "Trap packs",
    icon: <ShieldAlertIcon aria-hidden="true" />,
    title:
      "The hostile inputs Rox reads, how it handles each one, and the verdicts",
    href: "/home/traps",
  },
  {
    label: "Run demo PR",
    icon: <GitPullRequestIcon aria-hidden="true" />,
    title:
      "Start the full pipeline on a demo pull request with a one-token bug",
    run: "pr",
  },
  {
    label: "Run demo CI failure",
    icon: <CircleXIcon aria-hidden="true" />,
    title: "Start the full pipeline on a failed CI check of the demo app",
    run: "ci",
  },
  {
    label: "Run demo Sentry error",
    icon: <BugIcon aria-hidden="true" />,
    title:
      "Replay a recorded Sentry error of the demo app through the pipeline",
    run: "sentry",
  },
  {
    label: "Explain the latest run",
    icon: <SparklesIcon aria-hidden="true" />,
    title: "Ask Rox to explain the newest finished run in depth",
    text: "Explain the latest run in depth: what triggered it, the root cause with the exact files and lines, what Rox changed, every check and security finding, how it ended, and what I should do next.",
  },
];

const CHIP =
  "h-8 shrink-0 rounded-full border-ink/20 bg-white px-3 text-[13px] font-medium text-ink shadow-xs hover:border-ink/35 hover:bg-paper";
const ROW =
  "-mx-1 mb-2 flex gap-2 overflow-x-auto px-1 pb-1 [mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/** One row of chips above the message box. Scrolls sideways on narrow screens. */
export function Suggestions({
  onPick,
  disabled,
  judge = false,
}: {
  onPick: (text: string) => void;
  disabled?: boolean;
  /** Quick Judge Mode: demo runs and the trap packs instead of the questions. */
  judge?: boolean;
}) {
  const [starting, setStarting] = useState<DemoRunId | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (!judge)
    return (
      <div className={ROW}>
        {SUGGESTIONS.map((s) => (
          <Button
            key={s.label}
            type="button"
            variant="outline"
            disabled={disabled}
            title={s.text}
            onClick={() => onPick(s.text)}
            className={CHIP}
          >
            {s.icon}
            {s.label}
          </Button>
        ))}
      </div>
    );

  const act = async (chip: (typeof JUDGE)[number]) => {
    setNote(null);
    if (chip.href) return window.location.assign(chip.href);
    if (chip.text) return onPick(chip.text);
    if (!chip.run) return;
    setStarting(chip.run);
    const r = await startDemoRun(chip.run);
    setStarting(null);
    if (!r.ok) setNote(r.error);
  };
  return (
    <>
      <div className={ROW}>
        {JUDGE.map((c) => (
          <Button
            key={c.label}
            type="button"
            variant="outline"
            disabled={(disabled && Boolean(c.text)) || starting !== null}
            title={c.title}
            onClick={() => void act(c)}
            className={CHIP}
          >
            {c.icon}
            {starting && c.run === starting ? "Starting…" : c.label}
          </Button>
        ))}
      </div>
      {note && (
        <p role="alert" className="mb-2 px-2 text-[12px] text-destructive">
          {note}
        </p>
      )}
    </>
  );
}
