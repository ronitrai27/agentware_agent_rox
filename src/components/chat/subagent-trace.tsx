"use client";

// A subagent at work, drawn live from its `subagent.step` events:
//
//   â—Œ Running the Sentry subagent  [Sentry] [MCP]  2 of 3   âŒ„
//   â”‚ âœ“ Ran search_issues query:"is:unresolved"        â€º
//   â”‚ âœ“ Ran get_issue_details issueId:"PROJ-12"        â€º
//   â”‚ â—Œ Running get_event_stacktrace eventId:"â€¦"
//
// Each finished call opens to what the app returned; the subagent's answer closes the list.
import {
  BotIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import {
  formatDuration,
  type Step,
  type Subagent,
  type SubStep,
} from "@/lib/chat-model";
import { Markdown } from "./markdown";
import { useAutoOpen } from "./use-auto-open";

/** Subagents wear Rox's brand green, so their work reads apart from Rox's own steps. */
const ACCENT = {
  text: "text-green-800 dark:text-green-400",
  border: "border-green-800/30",
  badge: "border-green-800/25 bg-paper text-green-900",
  /** The answer card stays white, like every other block in the chat. */
  card: "border-ink/15 bg-white dark:bg-input/30",
};

const NAMES: Record<string, string> = {
  betterstack: "Better Stack",
  sentry: "Sentry",
  vercel: "Vercel",
  grafana: "Grafana",
};

function pretty(output: string): string {
  try {
    return JSON.stringify(JSON.parse(output), null, 2);
  } catch {
    return output;
  }
}

function StatusIcon({ status }: { status: SubStep["status"] }) {
  const Icon =
    status === "running"
      ? LoaderCircleIcon
      : status === "error"
        ? CircleAlertIcon
        : CircleCheckIcon;
  return (
    <TraceIcon>
      <Icon className={status === "running" ? "animate-spin" : undefined} />
    </TraceIcon>
  );
}

function SubStepRow({ step }: { step: SubStep }) {
  const verb =
    step.status === "running"
      ? "Running"
      : step.status === "error"
        ? "Failed"
        : "Ran";
  const line = (
    <TraceLine
      status={
        step.status === "running"
          ? "running"
          : step.status === "error"
            ? "error"
            : undefined
      }
    >
      <StatusIcon status={step.status} />
      <TraceTitle className="font-mono text-[12.5px]">
        <span className="font-sans">{verb}</span> {step.title}
      </TraceTitle>
      {step.status !== "running" && step.durationMs != null && (
        <TraceDescription>{formatDuration(step.durationMs)}</TraceDescription>
      )}
    </TraceLine>
  );
  if (step.status === "running" || !step.output) return line;

  const text = pretty(step.output);
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <CodeBlock
          size="sm"
          variant={step.status === "error" ? "destructive" : "default"}
        >
          <CodeBlockActions>
            <CodeBlockCopyButton value={text} />
          </CodeBlockActions>
          <CodeBlockContent className="max-h-64" lineNumbers>
            {text}
          </CodeBlockContent>
        </CodeBlock>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** The step of a tool that ran a subagent: open while it works, closed once it is done. */
export function SubagentTrace({
  step,
  subagent,
}: {
  step: Step;
  subagent: Subagent;
}) {
  const running = step.status === "running";
  const failed = step.status === "error";
  const name = NAMES[subagent.source] ?? subagent.source;
  const [open, setOpen] = useAutoOpen(running);

  const done = subagent.steps.filter((s) => s.status !== "running").length;
  const count = subagent.steps.length;
  const took = formatDuration(step.durationMs);

  return (
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine
          status={running ? "running" : failed ? "error" : undefined}
          className={failed ? undefined : ACCENT.text}
        >
          <TraceIcon>
            {running ? (
              <LoaderCircleIcon className="animate-spin" />
            ) : failed ? (
              <CircleAlertIcon />
            ) : (
              <BotIcon />
            )}
          </TraceIcon>
          <TraceTitle className="font-medium">
            {running
              ? `Running the ${name} subagent`
              : failed
                ? `The ${name} subagent failed`
                : `Ran the ${name} subagent`}
          </TraceTitle>
          <Badge variant="outline" className={ACCENT.badge}>
            {name}
          </Badge>
          <Badge variant="outline" className={ACCENT.badge}>
            MCP Â· read-only
          </Badge>
          <TraceDescription>
            {running
              ? count > 0
                ? `${done} of ${count}`
                : ""
              : `${count} ${count === 1 ? "call" : "calls"}${took ? ` Â· ${took}` : ""}`}
          </TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent
        className={`flex flex-col gap-2 text-[13px] ${ACCENT.border}`}
      >
        {subagent.question && (
          <p className="text-ink-soft">
            <span className="font-medium text-foreground">Asked:</span>{" "}
            {subagent.question}
          </p>
        )}
        {count === 0 && running && (
          <TraceLine status="running">
            <TraceTitle>Connecting to {name}â€¦</TraceTitle>
          </TraceLine>
        )}
        {subagent.steps.map((s) => (
          <SubStepRow key={s.stepId} step={s} />
        ))}
        {failed && step.error && (
          <div className="flex flex-col gap-1 text-destructive" role="alert">
            <p className="font-medium">{step.error.message}</p>
            {step.error.hint && <p>What to try: {step.error.hint}</p>}
          </div>
        )}
        {subagent.answer && (
          <div
            className={`group/answer relative flex flex-col gap-2 rounded-lg border px-3.5 py-3 ${ACCENT.card}`}
          >
            <div
              className={`flex items-center gap-1.5 text-[12px] font-medium ${ACCENT.text}`}
            >
              <BotIcon aria-hidden="true" className="size-3.5" />
              Answer from the {name} subagent
              <span className="ms-auto">
                <CodeBlockCopyButton value={subagent.answer} />
              </span>
            </div>
            <div className="max-h-80 overflow-y-auto pr-1 text-foreground">
              <Markdown text={subagent.answer} className="text-[13.5px]" />
            </div>
          </div>
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
