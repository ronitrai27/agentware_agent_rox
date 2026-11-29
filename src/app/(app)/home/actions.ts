"use server";

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  betterstackFromEnv,
  ensureWebhook,
} from "@agent/integrations/betterstack";
import {
  escapeTelegramHtml,
  telegramFromEnv,
} from "@agent/integrations/telegram";
import { revalidatePath } from "next/cache";
import { type AgentConfig, configProblem } from "@/lib/agent-config";
import { writeAgentConfig } from "@/lib/agent-config-store";
import {
  type BetterStackCheck,
  betterstackWebhookUrl,
  checkBetterStack,
  saveBetterStackConnection,
} from "@/lib/betterstack-connection";
import { db } from "@/lib/db";
import { invalidateInsights } from "@/lib/insights";
import {
  DEMO_REPO,
  findModel,
  PROVIDERS,
  type Provider,
  type SavedKey,
} from "@/lib/models";
import { checkProviderKey } from "@/lib/provider-check";
import {
  checkSlack,
  checkTelegram,
  findLinkedTelegramChat,
  getReportConnections,
  removeReportConnection,
  type SlackCheck,
  saveSlackConnection,
  saveTelegramConnection,
  setReportTo,
  type TelegramCheck,
  telegramStartLink,
} from "@/lib/report-connections";
import {
  checkSentry,
  getTriggers,
  type SentryCheck,
  saveSentryConnection,
  saveTriggers,
} from "@/lib/sentry-connection";
import { getSession } from "@/lib/session";
import { listRepos } from "@/lib/setup";
import { TRIGGER_PROVIDERS } from "@/lib/triggers";
import { recordAudit } from "@/lib/users";
import { encryptSecret } from "@/lib/vault";

// Every action is a public endpoint, so each one checks the session and never
// trusts what the browser sent.

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const run = promisify(execFile);
const SIGNED_OUT = {
  ok: false,
  error: "Your session ended. Sign in again.",
} as const;
const NOT_SAVED = {
  ok: false,
  error: "Rox could not reach its database, so nothing was saved. Try again.",
} as const;

async function audit(
  userId: string,
  type: string,
  data: Record<string, unknown>,
) {
  await recordAudit({ userId, actor: `user:${userId}`, type, data });
}

/** Refreshes the page and the repository shown in the sidebar. */
const refresh = () => revalidatePath("/home", "layout");

export async function saveRepo(name: string): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;

  let installationId: number | null = null;
  if (session.mode === "demo") {
    if (name !== DEMO_REPO) {
      return { ok: false, error: "Quick Demo Mode uses the bundled app." };
    }
  } else {
    try {
      const match = (await listRepos(session)).find((r) => r.name === name);
      if (!match) {
        return {
          ok: false,
          error:
            "Rox can no longer see that repository. Choose another, or add it on GitHub.",
        };
      }
      installationId = match.installationId;
    } catch {
      return { ok: false, error: "GitHub did not answer. Try again." };
    }
  }

  try {
    await db().query(
      `INSERT INTO user_setup (user_id, repo, repo_installation_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE
         SET repo = EXCLUDED.repo,
             repo_installation_id = EXCLUDED.repo_installation_id,
             updated_at = now()`,
      [session.uid, name, installationId],
    );
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "setup.repo", { repo: name });
  invalidateInsights(session.uid);
  refresh();
  return { ok: true };
}

export async function saveModels(
  orchestrator: string,
  subagent: string,
): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;

  const model = findModel(orchestrator);
  if (!model) return { ok: false, error: "Choose a brain agent model." };
  const sub = findModel(subagent);
  if (!sub) return { ok: false, error: "Choose a sub agent model." };

  try {
    await db().query(
      `INSERT INTO user_setup (user_id, orchestrator_model, subagent_model)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE
         SET orchestrator_model = EXCLUDED.orchestrator_model,
             subagent_model = EXCLUDED.subagent_model,
             updated_at = now()`,
      [session.uid, model.id, sub.id],
    );
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "setup.models", {
    orchestrator: model.id,
    subagent: sub.id,
  });
  refresh();
  return { ok: true };
}

/** Checks the key with its provider, then stores it encrypted. */
export async function saveProviderKey(
  provider: string,
  rawKey: string,
): Promise<Result<{ key: SavedKey }>> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  if (!Object.hasOwn(PROVIDERS, provider)) {
    return { ok: false, error: "Unknown provider." };
  }

  const id = provider as Provider;
  const { name } = PROVIDERS[id];
  const key = String(rawKey).trim();
  if (!/^[\x21-\x7e]{20,300}$/.test(key)) {
    return {
      ok: false,
      error: `That does not look like an API key from ${name}.`,
    };
  }

  const check = await checkProviderKey(id, key);
  if (!check.ok) {
    return {
      ok: false,
      error:
        check.reason === "rejected"
          ? `${name} rejected this key. Check it and paste it again.`
          : `${name} did not answer, so the key was not saved. Try again.`,
    };
  }

  const saved: SavedKey = {
    last4: key.slice(-4),
    models: check.models,
    savedAt: new Date().toISOString(),
  };
  try {
    const { iv, ciphertext, tag } = encryptSecret(key, `${session.uid}:${id}`);
    const client = await db().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "DELETE FROM provider_keys WHERE user_id = $1 AND provider = $2",
        [session.uid, id],
      );
      await client.query(
        `INSERT INTO provider_keys
           (user_id, provider, iv, ciphertext, tag, last4, models, verified_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          session.uid,
          id,
          iv,
          ciphertext,
          tag,
          saved.last4,
          saved.models,
          saved.savedAt,
        ],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    // Never log the key; the message comes from Postgres or the vault.
    console.error("saving a provider key failed:", (error as Error).message);
    return { ok: false, error: "The key is valid but could not be saved." };
  }
  await audit(session.uid, "setup.key_saved", { provider: id });
  refresh();
  return { ok: true, key: saved };
}

export async function removeProviderKey(provider: string): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  if (!Object.hasOwn(PROVIDERS, provider)) {
    return { ok: false, error: "Unknown provider." };
  }

  let removed: number | null;
  try {
    const result = await db().query(
      "DELETE FROM provider_keys WHERE user_id = $1 AND provider = $2",
      [session.uid, provider],
    );
    removed = result.rowCount;
  } catch {
    return {
      ok: false,
      error:
        "Rox could not reach its database, so the key was not deleted. Try again.",
    };
  }
  // Already gone, for example from another tab: nothing to record.
  if (removed) await audit(session.uid, "setup.key_removed", { provider });
  refresh();
  return { ok: true };
}

/** Asks the Docker engine for its version. Saved only if it answers. */
export async function checkDocker(): Promise<Result<{ version: string }>> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;

  let version: string;
  try {
    const { stdout } = await run(
      "docker",
      ["version", "--format", "{{.Server.Version}}"],
      { timeout: 8000, windowsHide: true },
    );
    version = stdout.trim();
    if (!version) throw new Error("no version");
  } catch {
    return {
      ok: false,
      error: "Docker is not answering. Start Docker Desktop, then check again.",
    };
  }

  try {
    await db().query(
      `INSERT INTO user_setup (user_id, sandbox, sandbox_checked_at)
       VALUES ($1, 'docker', now())
       ON CONFLICT (user_id) DO UPDATE
         SET sandbox = 'docker', sandbox_checked_at = now(), updated_at = now()`,
      [session.uid],
    );
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "setup.sandbox", { sandbox: "docker", version });
  refresh();
  return { ok: true, version };
}

/** The caps, tone, instructions and schedule under Settings. */
export async function saveAgentConfig(input: AgentConfig): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  if (!input || typeof input !== "object")
    return { ok: false, error: "Nothing to save." };
  const problem = configProblem(input);
  if (problem) return { ok: false, error: problem };
  const config: AgentConfig = {
    dayBudgetUsd: Math.round(input.dayBudgetUsd * 100) / 100,
    maxMinutes: input.maxMinutes,
    tone: input.tone,
    instructions: input.instructions.trim(),
    schedule: input.schedule,
    prAction: input.prAction,
  };
  try {
    await writeAgentConfig(session.uid, config);
  } catch {
    return NOT_SAVED;
  }
  const { instructions, ...logged } = config;
  await audit(session.uid, "agent.config", {
    ...logged,
    instructionsLength: instructions.length,
  });
  refresh();
  return { ok: true };
}

// ---------- Report connections (Slack now, Telegram later) ----------

/** Checks the Slack tokens in .env against Slack. Returns no token, only what they can do. */
export async function checkSlackConnection(): Promise<
  Result<{ check: SlackCheck }>
> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  return { ok: true, check: await checkSlack() };
}

/** Connects Slack: checks the token again and saves the channel the report goes to. */
export async function connectSlack(channelId: string): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  const check = await checkSlack();
  if (!check.ready)
    return { ok: false, error: check.error ?? "Slack is not ready." };
  // The channel must be one the bot is really in; the browser's word is not enough.
  const channel = check.channels.find((c) => c.id === channelId);
  if (!channel)
    return {
      ok: false,
      error: "Rox is not in that channel. Invite @rox to it in Slack first.",
    };
  try {
    await saveSlackConnection(session.uid, {
      workspace: check.workspace,
      workspaceId: check.workspaceId,
      botUser: check.botUser,
      channelId: channel.id,
      channelName: channel.name,
    });
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "connection.slack", {
    workspace: check.workspace,
    channel: channel.name,
  });
  revalidatePath("/home/connections");
  return { ok: true };
}

/** Checks the Telegram bot token and gives this user's Start link. Returns no token. */
export async function checkTelegramConnection(): Promise<
  Result<{ check: TelegramCheck; link: string | null }>
> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  const check = await checkTelegram();
  let link: string | null = null;
  try {
    link =
      check.ready && check.botUser
        ? telegramStartLink(session.uid, check.botUser)
        : null;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  return { ok: true, check, link };
}

/**
 * Connects Telegram: finds the chat that pressed Start with this user's link (Telegram's word,
 * not the browser's), saves it, and says hello there so the user sees it worked.
 */
export async function connectTelegram(): Promise<Result<{ chat: string }>> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  const check = await checkTelegram();
  if (!check.ready)
    return { ok: false, error: check.error ?? "Telegram is not ready." };
  let chat: Awaited<ReturnType<typeof findLinkedTelegramChat>>;
  try {
    chat = await findLinkedTelegramChat(session.uid);
  } catch (error) {
    return {
      ok: false,
      error: `Could not read the bot's messages: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!chat)
    return {
      ok: false,
      error:
        "No Start yet. Open the link, press Start in Telegram, then check again.",
    };
  try {
    await saveTelegramConnection(session.uid, {
      botUser: check.botUser,
      chatId: chat.id,
      chatName: chat.name,
    });
  } catch {
    return NOT_SAVED;
  }
  await telegramFromEnv()
    ?.sendMessage({
      chatId: chat.id,
      html: `<b>Rox is connected</b>\nRun reports will arrive here when Telegram is chosen in Settings › Workflow.\nChat: ${escapeTelegramHtml(chat.name)}`,
      signal: AbortSignal.timeout(8000),
    })
    .catch(() => null);
  await audit(session.uid, "connection.telegram", { chat: chat.name });
  revalidatePath("/home/connections");
  revalidatePath("/home/settings");
  return { ok: true, chat: chat.name };
}

/** Chooses which connected app gets the run reports. Only a connected app can be chosen. */
export async function chooseReportChannel(provider: string): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  if (provider !== "slack" && provider !== "telegram")
    return { ok: false, error: "Unknown app." };
  try {
    const { connections } = await getReportConnections(session.uid);
    if (!connections.some((c) => c.provider === provider))
      return {
        ok: false,
        error: `${provider === "slack" ? "Slack" : "Telegram"} is not connected yet. Connect it in Connections first.`,
      };
    await setReportTo(session.uid, provider);
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "settings.report_to", { provider });
  revalidatePath("/home/settings");
  revalidatePath("/home/connections");
  return { ok: true };
}

export async function disconnectReport(provider: string): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  if (provider !== "slack" && provider !== "telegram")
    return { ok: false, error: "Unknown app." };
  try {
    await removeReportConnection(session.uid, provider);
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "connection.removed", { provider });
  revalidatePath("/home/connections");
  return { ok: true };
}

// ---------- Sentry (wakes Rox) and the invocation triggers ----------

/** Checks the Sentry token in .env and lists the projects it can see. */
export async function checkSentryConnection(): Promise<
  Result<{ check: SentryCheck }>
> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  return { ok: true, check: await checkSentry() };
}

/** Connects one Sentry project: its webhooks will wake Rox for this user. */
export async function connectSentry(projectId: string): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  const check = await checkSentry();
  if (!check.ready || !check.org)
    return { ok: false, error: check.error ?? "Sentry is not ready." };
  // The project must be one the token really sees; the browser's word is not enough.
  const project = check.projects.find((p) => p.id === projectId);
  if (!project)
    return { ok: false, error: "The Sentry token cannot see that project." };
  try {
    await saveSentryConnection(session.uid, {
      org: check.org,
      project: project.slug,
      projectId: project.id,
    });
  } catch {
    return {
      ok: false,
      error:
        "Could not save. Another Rox user may have connected this project already.",
    };
  }
  await turnOnAllTriggers(session.uid, "sentry");
  await audit(session.uid, "connection.sentry", {
    org: check.org,
    project: project.slug,
  });
  revalidatePath("/home/connections");
  return { ok: true };
}

export async function disconnectSentry(): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  try {
    await saveSentryConnection(session.uid, null);
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "connection.removed", { provider: "sentry" });
  revalidatePath("/home/connections");
  return { ok: true };
}

/**
 * Turns on every trigger of one app, keeping the others as they are. Called when the app is
 * connected, so it wakes Rox without the user having to find Settings > Workflow.
 */
async function turnOnAllTriggers(uid: string, providerId: string) {
  const provider = TRIGGER_PROVIDERS.find((p) => p.id === providerId);
  if (!provider) return;
  const current = (await getTriggers(uid).catch(() => null)) ?? [];
  await saveTriggers(uid, [
    ...new Set([...current, ...provider.triggers.map((t) => t.id)]),
  ]).catch(() => {});
}

// ---------- Better Stack (wakes Rox) ----------

/** Checks the Better Stack token in .env and lists the heartbeats and monitors it can see. */
export async function checkBetterStackConnection(): Promise<
  Result<{ check: BetterStackCheck }>
> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  return { ok: true, check: await checkBetterStack() };
}

/**
 * Connects one heartbeat or monitor: its incidents will wake Rox for this user. Tries to register
 * Rox's webhook in Better Stack; when the plan does not allow outgoing webhooks (the free plan
 * answers 403), Rox polls the incidents API every minute instead (src/lib/betterstack-poller.ts).
 */
export async function connectBetterStack(
  kind: "heartbeat" | "monitor",
  id: string,
): Promise<
  Result<{ delivery: "webhook" | "polling"; webhookError: string | null }>
> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  const check = await checkBetterStack();
  if (!check.ready)
    return { ok: false, error: check.error ?? "Better Stack is not ready." };
  // It must be one the token really sees; the browser's word is not enough.
  const source = check.sources.find((s) => s.kind === kind && s.id === id);
  if (!source)
    return {
      ok: false,
      error: "The Better Stack token cannot see that heartbeat or monitor.",
    };
  const secret = process.env.BETTERSTACK_WEBHOOK_SECRET?.trim();
  const url = betterstackWebhookUrl();
  const s = betterstackFromEnv();
  // A webhook is faster; polling works on every plan. Either way the same code decides.
  let delivery: "webhook" | "polling" = "polling";
  let webhookError: string | null = null;
  if (secret && url && s)
    try {
      await ensureWebhook(s, url, secret);
      delivery = "webhook";
    } catch (error) {
      webhookError = error instanceof Error ? error.message : String(error);
    }
  else
    webhookError =
      "BETTERSTACK_WEBHOOK_SECRET or BETTERSTACK_WEBHOOK_URL is not set";
  try {
    await saveBetterStackConnection(session.uid, {
      kind,
      id,
      name: source.name,
    });
  } catch {
    return {
      ok: false,
      error:
        "Could not save. Another Rox user may have connected this heartbeat or monitor already.",
    };
  }
  await turnOnAllTriggers(session.uid, "betterstack");
  await audit(session.uid, "connection.betterstack", {
    kind,
    id,
    name: source.name,
    delivery,
  });
  revalidatePath("/home/connections");
  return { ok: true, delivery, webhookError };
}

export async function disconnectBetterStack(): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  try {
    await saveBetterStackConnection(session.uid, null);
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "connection.removed", { provider: "betterstack" });
  revalidatePath("/home/connections");
  return { ok: true };
}

/** Saves which events wake Rox. Only ids Rox knows are kept. */
export async function saveTriggerSelection(ids: string[]): Promise<Result> {
  const session = await getSession();
  if (!session) return SIGNED_OUT;
  const known = /^(github|sentry|vercel|betterstack|grafana):[a-z_]+$/;
  const clean = [...new Set(ids.filter((id) => known.test(id)))].slice(0, 50);
  try {
    await saveTriggers(session.uid, clean);
  } catch {
    return NOT_SAVED;
  }
  await audit(session.uid, "triggers.saved", { triggers: clean });
  return { ok: true };
}
