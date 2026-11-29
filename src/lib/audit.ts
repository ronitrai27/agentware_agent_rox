import { redactValue } from "@agent/redact";
import { db, withUser } from "./db";

export type AuditStream = "chain" | "pipeline" | "guardrails" | "webhooks";
export type AuditVerdict = "ALLOW" | "DENY" | "PASS" | "FAIL" | "INFO";

export type AuditEntry = {
  id: string;
  stream: AuditStream;
  occurredAt: string;
  seq: number | null;
  actor: string;
  actorRaw: string;
  source: string;
  type: string;
  actionLabel: string;
  detail: string;
  target: string | null;
  runId: string | null;
  sessionId: string | null;
  verdict: AuditVerdict;
  hash: string | null;
  prevHash: string | null;
  data: Record<string, unknown>;
};

export type AuditChainStatus = {
  ok: boolean;
  checked: number;
  firstBadSeq: number | null;
};

export type AuditSnapshot = {
  entries: AuditEntry[];
  chain: AuditChainStatus | null;
};

const ACTION_LABELS: Record<string, string> = {
  "auth.sign_in": "Signed in",
  "auth.sign_out": "Signed out",
  "setup.repo": "Repository selected",
  "setup.models": "Models updated",
  "setup.key_saved": "Model provider key saved",
  "setup.key_removed": "Model provider key removed",
  "setup.sandbox": "Docker sandbox verified",
  "agent.config": "Agent settings updated",
  "connection.slack": "Slack connected",
  "connection.telegram": "Telegram connected",
  "connection.sentry": "Sentry connected",
  "connection.betterstack": "Better Stack connected",
  "connection.removed": "Connection removed",
  "settings.report_to": "Report destination updated",
  "triggers.saved": "Workflow triggers updated",
  "vercel.connected": "Vercel connected",
  "grafana.connected": "Grafana connected",
  "session.created": "Chat session created",
  "session.deleted": "Chat session deleted",
  "demo.run_started": "Demo pipeline run started",
  "agent.error": "Chat agent error",
  "agent.stopped": "Chat turn stopped",
  "turn.rewound": "Chat turn rewound",
};

function humanizeType(type: string): string {
  if (ACTION_LABELS[type]) return ACTION_LABELS[type];
  return type
    .replaceAll(".", " · ")
    .replaceAll("_", " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

function normalizeVerdict(v: string | null | undefined): AuditVerdict {
  if (
    v === "ALLOW" ||
    v === "DENY" ||
    v === "PASS" ||
    v === "FAIL" ||
    v === "INFO"
  )
    return v;
  return "INFO";
}

function safeObj(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return redactValue(raw as Record<string, unknown>);
}

function compactSummary(data: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === null || v === undefined || v === "") continue;
    if (typeof v === "object") {
      if (Array.isArray(v)) parts.push(`${k}: ${v.length} items`);
      continue;
    }
    const text = String(v).replace(/\s+/g, " ").trim();
    if (!text) continue;
    parts.push(`${k}: ${text.length > 48 ? `${text.slice(0, 47)}…` : text}`);
    if (parts.length >= 3) break;
  }
  return parts.join(" · ");
}

function actorLabel(actor: string): string {
  if (actor.startsWith("user:")) return "User";
  if (actor === "web") return "Web UI";
  if (actor === "agent" || actor === "rox") return "Rox Agent";
  if (actor === "pipeline") return "Pipeline";
  return actor;
}

function inferChainSource(type: string, data: Record<string, unknown>): string {
  if (type.startsWith("demo.")) return "demo";
  if (type.startsWith("vercel.")) return "vercel";
  if (type.startsWith("grafana.")) return "grafana";
  if (type.startsWith("connection.")) {
    const provider = typeof data.provider === "string" ? data.provider : null;
    if (provider) return provider;
    const suffix = type.split(".")[1];
    if (suffix && suffix !== "removed") return suffix;
  }
  if (type === "auth.sign_in" && data.mode === "judge") return "demo";
  if (type === "auth.sign_in" && data.mode === "github") return "github";
  return "web";
}

function inferChainTarget(
  data: Record<string, unknown>,
  runId: string | null,
): string | null {
  if (typeof data.repo === "string") return data.repo;
  if (typeof data.provider === "string") return data.provider;
  if (typeof data.chat === "string") return data.chat;
  if (typeof data.project === "string") return data.project;
  if (typeof data.scenario === "string") return `demo:${data.scenario}`;
  if (typeof data.sessionId === "string")
    return `chat:${data.sessionId.slice(0, 8)}`;
  if (typeof data.runId === "string") return `run:${data.runId.slice(0, 8)}`;
  if (runId) return `run:${runId.slice(0, 8)}`;
  if (typeof data.login === "string") return `@${data.login}`;
  return null;
}

type ChainRow = {
  seq: string;
  id: string;
  occurred_at: Date;
  run_id: string | null;
  actor: string;
  type: string;
  verdict: string | null;
  data: Record<string, unknown> | null;
  prev_hash: string | null;
  hash: string;
};

async function readChainAudit(userId: string): Promise<AuditEntry[]> {
  const { rows } = await db().query<ChainRow>(
    `SELECT seq::text, id, occurred_at, run_id, actor, type, verdict, data,
            encode(prev_hash, 'hex') AS prev_hash, encode(hash, 'hex') AS hash
       FROM audit_events
      WHERE user_id = $1
      ORDER BY seq DESC
      LIMIT 300`,
    [userId],
  );
  return rows.map((r) => {
    const data = safeObj(r.data);
    const seq = Number(r.seq);
    const runId =
      r.run_id ?? (typeof data.runId === "string" ? data.runId : null);
    const sessionId =
      typeof data.sessionId === "string" ? data.sessionId : null;
    return {
      id: `chain:${r.id}`,
      stream: "chain",
      occurredAt: r.occurred_at.toISOString(),
      seq,
      actor: actorLabel(r.actor),
      actorRaw: r.actor,
      source: inferChainSource(r.type, data),
      type: r.type,
      actionLabel: humanizeType(r.type),
      detail: compactSummary(data) || "Recorded in hash-chained audit log",
      target: inferChainTarget(data, runId),
      runId,
      sessionId,
      verdict: normalizeVerdict(r.verdict),
      hash: r.hash,
      prevHash: r.prev_hash,
      data,
    };
  });
}

type WebhookRow = {
  delivery_id: string;
  received_at: Date;
  event: string;
  action: string | null;
  repo: string | null;
  sender: string | null;
  branch: string | null;
  sha: string | null;
  pr_number: number | null;
  title: string | null;
  listened: boolean;
  kind: string | null;
  reason: string;
  status: "ignored" | "active" | "superseded";
  superseded_by: string | null;
  redeliveries: number;
};

async function readWebhookAudit(userId: string): Promise<AuditEntry[]> {
  const { rows } = await db().query<WebhookRow>(
    `SELECT delivery_id, received_at, event, action, repo, sender, branch, sha,
            pr_number, title, listened, kind, reason, status, superseded_by, redeliveries
       FROM webhook_events
      WHERE user_id = $1
      ORDER BY received_at DESC
      LIMIT 200`,
    [userId],
  );
  return rows.map((r) => {
    const type = r.action ? `${r.event}.${r.action}` : r.event;
    const verdict: AuditVerdict =
      r.status === "active" && r.listened ? "ALLOW" : "INFO";
    const data = safeObj({
      deliveryId: r.delivery_id,
      event: r.event,
      action: r.action,
      repo: r.repo,
      sender: r.sender,
      branch: r.branch,
      sha: r.sha,
      prNumber: r.pr_number,
      title: r.title,
      listened: r.listened,
      kind: r.kind,
      status: r.status,
      reason: r.reason,
      supersededBy: r.superseded_by,
      redeliveries: r.redeliveries,
    });
    return {
      id: `webhook:${r.delivery_id}`,
      stream: "webhooks",
      occurredAt: r.received_at.toISOString(),
      seq: null,
      actor: r.sender ? `@${r.sender}` : "GitHub Webhook",
      actorRaw: r.sender ?? "github:webhook",
      source: "github",
      type,
      actionLabel: `GitHub ${type}`,
      detail: `${r.status}: ${r.reason}`,
      target: r.repo
        ? `${r.repo}${r.pr_number ? ` · PR #${r.pr_number}` : ""}`
        : null,
      runId: null,
      sessionId: null,
      verdict,
      hash: null,
      prevHash: null,
      data,
    };
  });
}

type SessionAuditRow = {
  id: string;
  seq: string;
  session_id: string;
  session_name: string;
  turn_id: string | null;
  occurred_at: Date;
  type: string;
  data: Record<string, unknown> | null;
  duration_ms: number | null;
};

async function readSessionGuardrailAudit(
  userId: string,
): Promise<AuditEntry[]> {
  return withUser(userId, async (client) => {
    const { rows } = await client.query<SessionAuditRow>(
      `SELECT e.id, e.seq::text, e.session_id, s.name AS session_name, e.turn_id,
              e.occurred_at, e.type, e.data, e.duration_ms
         FROM session_events e
         JOIN sessions s ON s.id = e.session_id
        WHERE e.type IN ('tool.completed', 'agent.error', 'agent.stopped', 'turn.rewound')
        ORDER BY e.occurred_at DESC
        LIMIT 300`,
    );
    return rows.map((r) => {
      const raw = safeObj(r.data);
      const trimmedOutput =
        typeof raw.output === "string" && raw.output.length > 1500
          ? `${raw.output.slice(0, 1500)}…`
          : raw.output;
      const data = {
        ...raw,
        ...(trimmedOutput !== undefined ? { output: trimmedOutput } : {}),
        ...(r.duration_ms != null ? { durationMs: r.duration_ms } : {}),
      };
      const toolName = typeof raw.name === "string" ? raw.name : null;
      const isGuard = toolName === "guard_input";
      const ok = raw.ok;
      let verdict: AuditVerdict = "INFO";
      let actionLabel = humanizeType(r.type);
      let detail = "";
      let source = "chat";

      if (r.type === "tool.completed" && toolName) {
        if (isGuard) {
          source = "guardrail";
          actionLabel = "Prompt-injection guardrail";
          verdict = ok === true ? "PASS" : "DENY";
          detail =
            typeof raw.summary === "string" && raw.summary
              ? raw.summary
              : ok === true
                ? "Passed input guardrail"
                : "Blocked by input guardrail";
        } else {
          source = toolName === "integration_query" ? "mcp" : "chat";
          actionLabel = `Tool: ${toolName}`;
          verdict = ok === false ? "FAIL" : "PASS";
          detail =
            typeof raw.summary === "string" && raw.summary
              ? raw.summary
              : ok === false
                ? "Tool returned an error"
                : "Completed";
        }
      } else if (r.type === "agent.error") {
        const kind = typeof raw.kind === "string" ? raw.kind : "";
        verdict = kind === "guardrail" ? "DENY" : "FAIL";
        if (kind === "guardrail") source = "guardrail";
        detail =
          typeof raw.message === "string" ? raw.message : "Agent turn failed";
      } else if (r.type === "agent.stopped") {
        detail =
          typeof raw.reason === "string"
            ? `Stopped (${raw.reason})`
            : "Stopped by user";
      } else if (r.type === "turn.rewound") {
        detail = "Conversation rewound to an earlier turn";
      }

      return {
        id: `session:${r.id}`,
        stream: "guardrails",
        occurredAt: r.occurred_at.toISOString(),
        seq: null,
        actor: isGuard ? "Input Guardrail" : "Rox Brain",
        actorRaw: isGuard ? "guardrail:input" : "agent:chat",
        source,
        type: toolName ? `${r.type}:${toolName}` : r.type,
        actionLabel,
        detail: detail || r.session_name,
        target: r.session_name,
        runId: null,
        sessionId: r.session_id,
        verdict,
        hash: null,
        prevHash: null,
        data,
      };
    });
  });
}

type PipelineAuditRow = {
  run_id: string;
  seq: number;
  at: Date;
  step: string;
  kind: string;
  title: string;
  status: string | null;
  ms: number | null;
  attempt: number | null;
  data: Record<string, unknown> | null;
  repo: string | null;
  pr_number: number | null;
  source: string;
  workflow_id: string;
  invoked_by: string;
};

async function readPipelineAudit(userId: string): Promise<AuditEntry[]> {
  const { rows } = await db().query<PipelineAuditRow>(
    `SELECT e.run_id, e.seq, e.at, e.step, e.kind, e.title, e.status, e.ms, e.attempt, e.data,
            r.repo, r.pr_number, r.source, r.workflow_id, r.invoked_by
       FROM run_events e
       JOIN runs r ON r.run_id = e.run_id
      WHERE r.user_id = $1
        AND (
          e.kind IN (
            'run.started', 'run.killed', 'run.aborted', 'run.timed_out',
            'run.budget_killed', 'run.crashed', 'run.unsupported', 'run.cancelled', 'run.failed',
            'agent.finished', 'security.injection_flagged', 'review', 'diagnosis',
            'pr.opened', 'pr.merged', 'pr.merge_failed'
          )
          OR (
            e.kind = 'run.completed'
            AND NOT EXISTS (
              SELECT 1 FROM run_events f
               WHERE f.run_id = e.run_id AND f.kind = 'agent.finished'
            )
          )
          OR (e.kind = 'check.finished' AND e.step IN ('gitleaks', 'semgrep', 'osv', 'trivy') AND e.status = 'fail')
          OR (e.kind = 'gate' AND e.status = 'fail')
        )
      ORDER BY e.at DESC
      LIMIT 150`,
    [userId],
  );
  return rows.map((r) => {
    const rawData = safeObj(r.data);
    const data = {
      ...rawData,
      step: r.step,
      seq: r.seq,
      workflowId: r.workflow_id,
      ...(r.ms != null ? { durationMs: r.ms } : {}),
      ...(r.attempt != null && r.attempt > 1 ? { attempt: r.attempt } : {}),
    };
    let verdict: AuditVerdict = "INFO";
    if (r.kind === "security.injection_flagged") verdict = "DENY";
    else if (
      r.status === "fail" ||
      r.status === "error" ||
      r.kind === "run.crashed" ||
      r.kind === "run.budget_killed" ||
      r.kind === "pr.merge_failed"
    )
      verdict = "FAIL";
    else if (
      r.status === "pass" ||
      r.kind === "pr.opened" ||
      r.kind === "pr.merged" ||
      r.kind === "run.fixed"
    )
      verdict = "PASS";

    const target = [
      r.repo,
      r.pr_number ? `PR #${r.pr_number}` : null,
      `run:${r.run_id.slice(0, 8)}`,
    ]
      .filter(Boolean)
      .join(" · ");

    return {
      id: `pipeline:${r.run_id}:${r.seq}`,
      stream: "pipeline",
      occurredAt: r.at.toISOString(),
      seq: null,
      actor: `Pipeline · ${r.step}`,
      actorRaw: `pipeline:${r.step}`,
      source: r.source || "pipeline",
      type: `${r.step}:${r.kind}`,
      actionLabel: `${r.step} · ${humanizeType(r.kind)}`,
      detail: r.title,
      target,
      runId: r.run_id,
      sessionId: null,
      verdict,
      hash: null,
      prevHash: null,
      data,
    };
  });
}

export async function getAuditChainStatus(): Promise<AuditChainStatus | null> {
  try {
    const { rows } = await db().query<{
      ok: boolean;
      checked: string;
      first_bad_seq: string | null;
    }>(
      "SELECT ok, checked::text, first_bad_seq::text FROM audit_chain_status()",
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ok: Boolean(r.ok),
      checked: Number(r.checked),
      firstBadSeq: r.first_bad_seq ? Number(r.first_bad_seq) : null,
    };
  } catch {
    return null;
  }
}

export async function listAuditEntries(userId: string): Promise<AuditSnapshot> {
  const [chainRows, webhookRows, guardrailRows, pipelineRows, chain] =
    await Promise.all([
      readChainAudit(userId).catch(() => []),
      readWebhookAudit(userId).catch(() => []),
      readSessionGuardrailAudit(userId).catch(() => []),
      readPipelineAudit(userId).catch(() => []),
      getAuditChainStatus(),
    ]);

  const entries = [
    ...chainRows,
    ...guardrailRows,
    ...pipelineRows,
    ...webhookRows,
  ].sort(
    (a, b) =>
      new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime(),
  );

  return { entries, chain };
}

export function auditEntriesToCsv(entries: AuditEntry[]): string {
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
  const body = entries.map((e) =>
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
  return [head.join(","), ...body].join("\n");
}
