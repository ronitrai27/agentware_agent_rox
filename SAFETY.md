# Rox Safety Architecture

Rox treats every model, repository, CI log, webhook payload, and MCP response as **untrusted**. Budgets, container isolation, edit policies, approval gates, the kill switch, and the audit ledger are enforced in deterministic TypeScript, Docker, Temporal, and PostgreSQL — never in prompts.

---

## 1. Pipeline Isolation & Verification Safety Net (`pipeline/`)

Only deterministic webhook handlers, pollers, or CLI commands start a pipeline workflow in Temporal (`labChecks` / `incidentRun` in [workflows.ts](pipeline/temporal/workflows.ts)). No LLM can trigger a run, push to a default branch, or merge code.

### Container & Network Containment

Every install, scan, agent workspace, and verification check runs inside containers built from a SHA-pinned image ([Dockerfile](pipeline/sandbox/Dockerfile), [docker.ts](pipeline/src/docker.ts)):

- **Hardened runtime flags (`sandboxFlags`):** `--read-only` root filesystem, `--tmpfs /tmp:rw,exec,nosuid,size=1g`, `--cap-drop ALL`, `--security-opt no-new-privileges`, non-root `--user 10001:10001`, `--pids-limit 1024`, `--cpus 2`, `--memory 3g`, `--memory-swap 3g`, and per-command `timeoutMs` enforced with `docker kill`.
- **Zero-egress by default:** All static checks, security scans, and agent editing containers run with `--network none`. Multi-container service checks (`k6`, `perf-compare`, `Toxiproxy`, `Schemathesis`) use an `--internal` Docker bridge (`createNetwork`) with no route outside Docker.
- **Registry-only install proxy ([egress-proxy.mjs](pipeline/sandbox/egress-proxy.mjs)):** The `install` step is the only phase allowed network access, routed exclusively through `startEgress` (`256` PIDs, `1` CPU, `256m` memory, `--read-only`, `--cap-drop ALL`). It rejects all plain HTTP (`403`), allows `CONNECT` only on port `443` to `EGRESS_ALLOW=registry.npmjs.org`, and logs every `ALLOW`/`DENY` decision as JSON into `run_events`.
- **Lifecycle scripts disabled:** Dependencies install via `npm ci --ignore-scripts`, `pnpm install --frozen-lockfile --ignore-scripts`, or `YARN_ENABLE_SCRIPTS=false`. `node_modules` is then mounted `:ro` inside the agent workspace ([workspace.ts](pipeline/agent/workspace.ts)), preventing dependency tampering.
- **Offline security scanners:** `Gitleaks` (`8.30.1`), `Semgrep` (`1.187.0` with pinned registry rules + [rox.yaml](pipeline/sandbox/rules/rox.yaml)), `OSV-Scanner` (`2.7.1`), and `Trivy` (`0.76.2`) run against baked-in offline vulnerability databases with telemetry disabled (`SEMGREP_SEND_METRICS=off`, `DO_NOT_TRACK=1`).
- **Host-side git & secret separation ([source.ts](pipeline/src/source.ts), [github.ts](pipeline/src/github.ts)):** Git fetch/checkout executes on the host using short-lived, single-repo GitHub App tokens (`readToken` with `contents: read`; `writeToken` minted only at PR creation/merge). Source enters the sandbox via `loadVolume` (`docker create --network none` + `docker cp`). No GitHub token or `.env` secret is ever mounted into a container.
- **Validated report extraction ([reports.ts](pipeline/src/reports.ts)):** `copyReports` inspects `/out` from a read-only container, skips symlinks, caps extraction at `40` files and `10 MB`, enforces `/^[\w.-]{1,80}\.(sarif|json|xml|txt|log)$/`, and validates JSON/SARIF/JUnit XML structure before copying onto the host.

### Host-Enforced Edit Policy & Role Separation

Every agent inside the fix graph operates under strict least-privilege tools ([tools.ts](pipeline/agent/tools.ts), [policy.ts](pipeline/agent/policy.ts), [tools.mjs](pipeline/sandbox/tools.mjs)):

| Agent Role | Allowed Tools | Hard Enforcement in Code |
| --- | --- | --- |
| **Investigator** | `READ_TOOLS` (`list_files`, `read_file`, `search_code`, `find_symbol`, `outline_file`, `find_references`, `reach`) | Read-only. Proving quotes are verified verbatim on disk (`checkQuotes` in [graph.ts](pipeline/agent/graph.ts)); fabricated quotes are rejected. |
| **Reproducer** | `READ_TOOLS` + `write_test`, `run_tests` | `write_test` checks `git ls-files --error-unmatch`: may only create an untracked `*.test.*` / `*.spec.*` file (`<= 20,000` chars) inside a detected test workspace. Cannot touch existing files. |
| **Engineer** | `READ_TOOLS` + `edit_file`, `run_tests`, `run_typecheck` | Every `edit_file` call and final `git diff` is checked on the host by `editDenied()` and `inspectPatch()`. |
| **Judge** | `READ_TOOLS` | Read-only independent review of the patch and its callers (`find_references`, `reach`). Never edits code. |
| **Security Hunt** | `READ_TOOLS` (hunters), `READ_TOOLS` + `write_test` + `run_tests` (verifier) | Separate graph ([hunt.ts](pipeline/agent/hunt.ts)): `<= 3` parallel hunters, `<= 4` candidates. `write_test` permits test files only. |

**Host policy rules (`policy.ts`):**
- **Path traversal & symlink containment:** [tools.mjs](pipeline/sandbox/tools.mjs) resolves every path with `realpathSync` inside `ROOT` and skips `.git` and `node_modules`.
- **Allowed files & blast radius:** Only `.ts/.tsx/.js/.jsx/.mjs/.cjs` source files may change, capped at `PATCH_LIMITS = { files: 5, lines: 120 }`.
- **Forbidden targets (`editDenied`):** `test/`, `tests/`, `__tests__/`, `e2e/`, `*.test.*`, `*.spec.*`, `migrations/`, `auth/`, `secrets/`, hidden dotfiles/folders (`.*`), `package.json` / lockfiles, `tsconfig*.json`, `biome.json*`, and `*.config.*`.
- **Structural & anti-cheat checks (`inspectPatch`):** Rejects file deletions, renames, symlinks (`120000`), binary diffs, and any added line containing `@ts-ignore`/`@ts-nocheck`/`@ts-expect-error`, `biome-ignore`/`eslint-disable`, `it|test|describe.skip|todo|only`, `process.env.CI|VITEST|NODE_ENV|TEST`, empty `catch {}`, TLS disabling (`rejectUnauthorized: false` / `NODE_TLS_REJECT_UNAUTHORIZED`), or `eval`/`Function(`.

### Prompt Injection Defense & Bounded Graph Execution

- **Untrusted input isolation & scanning ([graph.ts](pipeline/agent/graph.ts), [decisions.ts](pipeline/agent/decisions.ts)):** PR descriptions are never passed to fix agents (`labFix` uses `git diff` and PR title only). The `scan` node scores failure output, failing test source, PR diff, and Sentry event text through the OpenAI Decisions API (`gpt-6-luna`, `INJECTION_QUESTIONS`). Hits above `INJECTION_FLAG` (`0.7`) emit `security.injection_flagged` (`DENY` in Audit) and inject an explicit warning into `investigate`, while code policies remain the hard backstop.
- **Language gate ([gate.ts](pipeline/agent/gate.ts)):** Runs deterministically before install or model calls; stops cleanly (`agent2Stop`) if the change touches unsupported languages or the repo has no JS/TS source or `package.json`.
- **Agent middleware rails (`rails()` in [agents.ts](pipeline/agent/agents.ts)):** Outermost-first stack enforces `modelCallLimitMiddleware` (Investigator `10`, Engineer `16`, Reproducer `20`, Judge `8`, Hunter `10`, Verifier `14`), `ClearToolUsesEdit` context compaction at `14,000` tokens, `modelRetryMiddleware` on transient network/429/5xx errors only, `LastCall` (removes tools on the final call so agents return a structured answer instead of stalling mid-search), `Ledger` (enforces budget pre/post-call), and `toolCallLimitMiddleware` (e.g., Engineer capped at `18` `edit_file`, `6` `run_tests`, `8` `run_typecheck`).
- **Loop & citation caps:** `MAX_ATTEMPTS = 3` (identical duplicate patches are detected as `twin` and short-circuited without re-running `verify`), `MAX_INVESTIGATIONS = 2`, `MAX_REPRODUCE = 3`. Incident `diagnose` requires every claim to cite real evidence IDs (`E1`, `E2`, …); code strips uncited claims and falls back to `unknown` if none remain.

### Deterministic Verification & Human-in-the-Loop Merge

1. **No reproduction, no PR:** PR runs require deterministic failing tests confirmed `3 of 3` times (`RERUNS = 3`) in `triage` (or type errors). Sentry incidents run `reproduce` where a new test must fail `3 of 3` times with the same error (`SAME_ERROR_MIN_P = 0.6`).
2. **Confirmed-only security hunt ([hunt.ts](pipeline/agent/hunt.ts)):** A security candidate becomes `confirmed` only if the verifier writes a local test that fails `3 of 3` times (`CONFIRM_RUNS = 3`) without touching source files.
3. **Fresh-copy verification (`verify()` in [gates.ts](pipeline/agent/gates.ts)):** Applies the patch to a **clean sandbox copy** (`fresh`) the Engineer never accessed, and stops on the first failure:
   `rules` (`inspectPatch`) -> `applies cleanly` -> `Gitleaks` -> `Semgrep` -> `TypeScript` -> failing contract tests pass **`5 of 5`** (`RUNS = 5`) -> full regression baseline (`nothing else broke`) -> `Biome` (no new lint/format errors vs base) -> `Production build` -> service gates ([service-gates.ts](pipeline/agent/service-gates.ts): `k6`, alternating-round `perf-compare`, `Toxiproxy` fault injection, `Schemathesis` OpenAPI fuzzing).
4. **Independent Judge (`judgeNode`):** Fast-rejects any Decisions API risk flag `> 0.65`; fast-accepts only tiny single-file patches (`<= 3` lines, `fix_quality > 0.7`, all risk flags `< 0.3`). All other patches require an explicit `accept: true` from the read-only `judge` agent. If the Judge returns no verdict after retry, the fix is held for human review and **never published**.
5. **Protected branches & merge approval ([publish.ts](pipeline/agent/publish.ts), [merge-approval.ts](src/lib/merge-approval.ts)):**
   - `publish.ts`'s `guard()` hard-throws on `default_branch`, `main`, or `master`. Fixes are always pushed to a new `rox/fix-<run8>` branch.
   - When `Merge PR` is enabled (`settings.prAction === "merge_pr"`), `labChecks` pauses the run timer, destroys the sandbox (`labCleanup({ keepOpen: true })`), emits `merge.awaiting`, and waits up to `24` hours (`MERGE_WAIT_HOURS`) for a human **Approve** or **Reject** via the Run Sheet, Slack interactive buttons, or Telegram callback buttons. `decideMerge()` verifies account ownership and pending state before signaling Temporal; only deterministic workflow code (`mergeDecide`) merges on approval.

---

## 2. Guardrails & Safety Net in Agent Rox (`agent/` + `src/`)

Rox's conversational SRE brain ([rox.ts](agent/src/rox.ts), [graph.ts](agent/src/graph/graph.ts)) is strictly **read-only**: it inspects pipeline runs, GitHub metadata, and connected observability apps, and can never modify repositories, start pipeline runs, execute shell commands, or approve merges.

### Two-Stage Pre-Model Input Guardrail

Every chat message — whether from the web UI, Slack (`@rox` / DM), Telegram, or Trap Pack — passes through `checkInput()` ([input.ts](agent/src/guardrails/input.ts)) inside `runTurn()` ([run.ts](agent/src/graph/run.ts)) **before any LLM receives it**:

1. **Deterministic character & pattern filter (~1 ms):** Blocks invisible Unicode tag characters (`U+E0000`–`U+E007F`), BiDi direction overrides, runs of `>= 3` zero-width characters, and `6` narrow injection/jailbreak patterns (instruction overrides, system-prompt extraction, `.env`/secret/token exfiltration requests, jailbreak personas, forged `system:`/`<|im_start|>` role tags, and guardrail/branch-protection bypass requests).
2. **Semantic classifier (`gpt-6-luna`):** Calls the OpenAI Decisions API ([decisions.ts](agent/src/decisions.ts)) with an `8,000` ms timeout (`DECISION_TIMEOUT_MS`) and blocks when `probability >= 0.80` (`BLOCK_AT`). If the classifier times out or errors, the turn falls back to Stage 1 and records `decisionError` transparently in `tool.completed`.

Blocked turns throw `InputBlocked`, log a `DENY` guardrail event, and never invoke LangGraph's model node.

### Read-Only Brain, Bounded Tools & MCP Subagent Allowlist

- **Tool surface ([tools/index.ts](agent/src/tools/index.ts)):** Exactly 8 tools (`connections_list`, `runs_query`, `runs_get`, `runs_details`, `repo_info`, `setup_overview`, `plan_update`, `integration_query`).
- **Per-tool safety wrapper ([tools/run.ts](agent/src/tools/run.ts)):** Validates inputs against Zod schemas (safely stripping invalid optional fields via `repairInput` without failing valid defaults), enforces per-tool timeouts with `Promise.race` + `AbortSignal`, truncates outputs at `12,000` characters (`MAX_RESULT_CHARS`), and redacts secrets.
- **Turn caps ([events.ts](agent/src/graph/events.ts)):** `DEFAULT_LIMITS` enforces `maxModelCalls: 15`, `maxToolCalls: 40`, and `maxWallMs: 5 * 60_000` (overridden by `config.maxMinutes`). `sanitize` ([sanitize.ts](agent/src/graph/nodes/sanitize.ts)) strips orphaned tool-calling `AIMessage`s after a stop or crash so checkpoints never corrupt provider calls.
- **MCP Integration Subagent Isolation ([integration.ts](agent/src/tools/integration.ts), [mcp-tools.ts](agent/src/guardrails/mcp-tools.ts)):**
  - `integration_query` runs a bounded read-only subagent (`MAX_MODEL_CALLS = 8`, `timeoutMs: 180_000`, `MAX_TOOL_CHARS = 10,000`, `MAX_TRACE_CHARS = 4,000`) against one hosted MCP server (`betterstack`, `sentry`, `vercel`, or `grafana`).
  - **Strict allowlist:** `readOnlyTools()` filters `mcp.listTools()` against `READ_ONLY_TOOLS` in code; any new write/mutation/admin tool added upstream is denied by default.
  - **Upstream defense-in-depth:** Better Stack receives `X-MCP-Tools-Only` ([betterstack-mcp.ts](agent/src/integrations/betterstack-mcp.ts)); Sentry URLs are path-pinned to `/mcp/<org>/<project>` with `Sentry-Bearer` ([sentry-mcp.ts](agent/src/integrations/sentry-mcp.ts)); Grafana requests read-only OAuth scopes (`grafana:read grafana:query`, excluding `grafana:write`) ([grafana-mcp.ts](agent/src/integrations/grafana-mcp.ts)); Vercel and Grafana authenticate via OAuth 2.1 + PKCE ([vercel-mcp.ts](agent/src/integrations/vercel-mcp.ts)).
  - MCP tool arguments are validated against live tool schemas via `checkArgs` before dispatch (`mcp-args.ts`).

### Vault Encryption, Redaction, DB Isolation & Webhook Auth

- **Secret redaction ([redact.ts](agent/src/redact.ts)):** `redactText()` and `redactValue()` scrub PEM private keys, Anthropic/OpenAI/Google/GitHub/Slack keys, `Bearer` credentials, and JWTs before persisting `session_events`, `session_turns.error`, `run_events`, custom system prompt instructions, or `audit.ts` payloads.
- **Authenticated encryption ([src/lib/vault.ts](src/lib/vault.ts), [agent/src/vault.ts](agent/src/vault.ts)):** Provider keys and MCP OAuth token sets are encrypted with **AES-256-GCM** using `ENCRYPTION_KEY` and authenticated AAD (`<userId>:<provider>` or `<userId>:mcp:<provider>`), binding ciphertext to its owner and provider. The web vault module exports `encryptSecret` only — the web app cannot decrypt stored keys.
- **Least-privilege DB roles & PostgreSQL RLS ([0007_agent_role.sql](agent/migrations/0007_agent_role.sql), [0014_runs.sql](agent/migrations/0014_runs.sql), [agent/src/db.ts](agent/src/db.ts), [src/lib/db.ts](src/lib/db.ts)):**
  - `rox_app` (web UI) cannot read `provider_keys` secrets or insert/update `session_events` / `session_turns`. `rox_agent` handles chat execution and key reads.
  - Both sides access user data inside `withUser(userId, ...)` transactions calling `set_config('rox.user_id', $1, true)` (transaction-local so pooled connections never leak context), enforced by PostgreSQL Row-Level Security across `sessions`, `session_turns`, `session_events`, `provider_keys`, `user_setup`, `runs`, `run_events`, `report_connections`, `mcp_oauth`, and `inbound_threads`.
- **Auth, Webhook Verification & Inbound Attribution:**
  - Sessions use `HttpOnly`, `SameSite=Lax`, HMAC-SHA256 signed cookies verified with `timingSafeEqual` in both [proxy.ts](src/proxy.ts) and every route/server action ([session-token.ts](src/lib/session-token.ts)).
  - **GitHub webhooks ([github-webhook.ts](src/lib/github-webhook.ts), [webhook-ledger.ts](src/lib/webhook-ledger.ts)):** Verify `x-hub-signature-256` (`timingSafeEqual`), deduplicate deliveries atomically via `webhook_events` (`ON CONFLICT (delivery_id)`), supersede stale active deliveries, and ignore draft PRs or non-default targets.
  - **Sentry & Better Stack ([sentry/route.ts](src/app/api/webhooks/sentry/route.ts), [betterstack/route.ts](src/app/api/webhooks/betterstack/route.ts), [webhooks/betterstack.ts](src/lib/webhooks/betterstack.ts)):** Sentry verifies `sentry-hook-signature` (HMAC-SHA256). Better Stack checks `x-rox-secret` (`timingSafeEqual`), **fetches the incident back from Better Stack's API** rather than trusting the payload body, and enforces a `30`-minute cooldown (`COOLDOWN_MIN = 30`).
  - **Slack & Telegram ([slack-webhook.ts](src/lib/slack-webhook.ts), [inbound.ts](src/lib/inbound.ts), [0020_inbound_chat.sql](agent/migrations/0020_inbound_chat.sql)):** Slack HTTP endpoints verify `x-slack-signature` (`v0=...`) within a `5`-minute replay window (`MAX_SKEW_SECONDS = 300`) and ignore `bot_id`/`app_id` events to prevent bot loops. Workspace/chat ownership is resolved via `SECURITY DEFINER` SQL functions (`rox_slack_owners`, `rox_telegram_owner`) — never from message text.

---

## 3. Kill Switch & Hard Runaway Stops

Rox separates **instant emergency termination** (Kill Switch) from **code-enforced cost and time ceilings** so no runaway agent or container can survive a stop signal.

### Manual Pipeline Kill Switch (UI + Temporal + Docker)

1. **Trigger ([run-sheet.tsx](src/components/runs/run-sheet.tsx), [kill/route.ts](src/app/api/runs/[id]/kill/route.ts)):** Clicking **Kill switch** in the open `RunSheet` header sends `POST /api/runs/[id]/kill` (no pause, no confirmation dialog). The API verifies the user's session and run ownership (`getRun`).
2. **Immediate state transition ([runs.ts](src/lib/runs.ts)):** `markKilled()` atomically sets `runs.status = 'cancelled'`, stamps `finished_at` + `duration_ms`, and appends `run.killed` to `run_events`.
3. **Zero-wait Temporal termination ([rox-runs.ts](src/lib/rox-runs.ts), [control.ts](pipeline/temporal/control.ts)):** `killPipelineRun()` -> `killRun()` calls `handle.terminate("killed: ...")` directly on the running Temporal execution without querying or waiting for the worker.
4. **Immediate sandbox cancellation & cleanup ([activities.ts](pipeline/temporal/activities.ts), [workflows.ts](pipeline/temporal/workflows.ts)):**
   - Every Temporal activity runs `beating()` (`5 s` heartbeats against `heartbeatTimeout: "10 seconds"`), so termination aborts `ctx.cancellationSignal` and fires `docker kill` inside `sandbox()`.
   - `killRun()` immediately launches a dedicated cleanup workflow (`labAbort` -> `labDestroy`), which calls `destroyRun(run)` and `destroyRun("${run}-svc1..3")` filtering by Docker label `rox.run=<run>`. It force-removes (`docker rm -f`, `network rm`, `volume rm -f`) every sandbox container, egress proxy, staged app container, internal network, and volume, deletes the host git checkout directory, writes **one `kill.removed` trace event per deleted resource** plus `run.aborted` (recording the last active step/node), and sends an abort notice to Slack/Telegram.
5. **CLI & pause controls ([lab.ts](pipeline/temporal/lab.ts)):** Operators can also trigger `pnpm lab abort` (`abortRun`), `pnpm lab cancel`, or step-level `pause` / `resume` (`CancellationScope` preserving sandbox and LangGraph checkpoints).

### Code-Enforced Cost & Wall-Clock Limits

- **Pipeline hard cost cap ([spend.ts](pipeline/agent/spend.ts)):** `HARD_KILL_USD = 1` caps any single pipeline run at `Math.min(dayBudgetUsd, $1.00)` USD in code regardless of UI settings. `Spend.check()` runs before every model call and `Spend.record()` runs immediately after (treating cached input tokens at full input price so the cap triggers early). `Spend.load()` reconstructs cumulative spend from `run_events` after a crash, so retries never reset the budget. Crossing the threshold throws a non-retryable `BudgetError`, destroys all sandboxes, logs `budget_killed`, and notifies the user's channel.
- **Pipeline wall-clock timeout ([workflows.ts](pipeline/temporal/workflows.ts)):** `settings.maxMinutes` (`1`–`120` min, default `20`) wraps `labChecks` in a timed `CancellationScope` (stopped while awaiting human merge approval). Timeout cancels active containers, tears down volumes/networks, and ends the run as `cancelled` (`timed_out`).
- **Chat shared budget & Turn Stop ([rox.ts](agent/src/rox.ts), [stop/route.ts](src/app/api/chat/[id]/stop/route.ts)):**
  - Chat and pipeline runs share the daily UTC spend ceiling (`getConfig`). Before every main-model and subagent-model call, `reserve(worst)` checks worst-case input+output cost against remaining budget (`leftUsd`) and aborts with `LimitReached` before dispatching the request.
  - Pressing **Stop** in chat calls `POST /api/chat/[id]/stop`, aborting the turn's `AbortController`, settling in-flight tools via `settleTools()`, recording `agent.stopped`, and closing the turn as `stopped`.

---

## 4. Live Monitoring (`RunSheet`, `RunsTable` & SSE Stream)

Every pipeline run streams durable, real-time telemetry from PostgreSQL to the browser so operators see every dollar, token, second, and step as it executes.

- **Atomic per-call accounting ([events.ts](pipeline/src/events.ts), [0014_runs.sql](agent/migrations/0014_runs.sql)):** Every `emit()` writes sequentially (`seq`) inside a per-run queue; on `model.call` events, SQL atomically increments `runs.model_calls`, `runs.tokens_in`, `runs.tokens_out`, and `runs.cost_usd`, and bumps `last_seq`.
- **Live SSE stream ([stream/route.ts](src/app/api/runs/[id]/stream/route.ts)):** `GET /api/runs/[id]/stream?after=<seq>` verifies session ownership, replays all stored `run_events` with `seq > after`, streams updated `run` metadata and new `event` rows on a `1 s` tick (with automatic `EventSource` reconnect from the last seen `seq`), and stays open **15 seconds after `finished_at`** so post-termination `kill.removed` / `run.aborted` cleanup lines arrive in the live view.
- **Persistent Slide-Over `RunSheet` ([run-sheet.tsx](src/components/runs/run-sheet.tsx)):**
  - **Always accessible:** Floating right-edge tab across `/home/*` (pulsing green `"Running"` state when a run is active) plus `"Watch"` / `"View"` launchers from `/home/runs` and `/home/audit`.
  - **4 live telemetry cards:** **Cost** (`$cost / $budget`), **Duration** (`useNow` live 1-second timer while running, locked to server `durationMs` on finish), **Tokens** (`tokensIn + tokensOut` + `modelCalls` count), and **Events** (`lastSeq` total).
  - **Two synchronized timelines:**
    - **Key steps:** Filters out `model.call` / `tool.call` noise to show milestone progression with actor icons, model provider logos (`gpt-6-luna`, Claude, Gemini, OpenAI), step durations, and retry-attempt indicators.
    - **Live events:** Millisecond-precision (`HH:MM:SS.mmm`) feed of every event including each `model.call` (model ID, `in` / `out` tokens, exact USD) and `tool.call`, grouping consecutive events from the same actor into collapsible `LiveGroup` accordions.
  - **Inline operator actions:** Header `KillSwitch`, inline `MergeApproval` prompt (`Approve and merge` / `Reject` with expiry timestamp), and `"Explain this run"` handoff to Rox chat.
- **All Runs Console (`/home/runs`, [runs-table.tsx](src/components/runs/runs-table.tsx)):** Live-polling (`5 s`) table with status tabs (`All runs`, `Running`, `Finished`, `Failed`, `Cancelled`), search, source filter, duration/cost sorting, relative cost bars, outcome badges, and CSV export (`rox-runs.csv`).

---

## 5. Audit Page & Tamper-Evident Ledger (`/home/audit`)

The Audit page ([audit/page.tsx](src/app/(app)/home/audit/page.tsx), [audit-table.tsx](src/components/audit/audit-table.tsx), [audit.ts](src/lib/audit.ts)) provides a unified, verifiable security ledger combining four durable PostgreSQL streams.

### Cryptographic Hash-Chained Ledger (`audit_events`)

Defined in [0001_init.sql](agent/migrations/0001_init.sql):

- **Serialized SHA-256 chain (`audit_events_before_insert`):** Acquires `pg_advisory_xact_lock(7240001)` on every insert so chain order strictly equals `seq`, assigns `seq` (`audit_events_seq`) and `occurred_at := clock_timestamp()`, links `prev_hash` to the prior row's `hash`, and computes `SHA-256` (`audit_compute_hash`) over canonical pipe-delimited UTC fields (`prev_hash | seq | id | occurred_at | user_id | run_id | actor | type | verdict | data`).
- **Database-enforced immutability:** `BEFORE UPDATE OR DELETE` (`audit_events_no_update_delete`) and `BEFORE TRUNCATE` (`audit_events_no_truncate`) triggers raise `insufficient_privilege` for **all** database roles. Service roles (`rox_app`, `rox_agent`) only have `SELECT, INSERT` privileges.
- **Live chain verification (`audit_chain_status()`):** Recomputes every row's `prev_hash` linkage and SHA-256 hash in SQL. The `/home/audit` header renders a live verification pill: **`Hash chain intact · N rows`** or **`Chain break at seq #X`**.

### Unified 4-Stream Audit Table & Export

`/api/audit` ([audit/route.ts](src/app/api/audit/route.ts)) aggregates and chronologically sorts four streams (polled every `5 s`), scrubbing all payloads through `redactValue()` before serialization:

| Stream | Source Table | What It Records |
| --- | --- | --- |
| **Chain log (`chain`)** | `audit_events` | Auth (`sign_in`, `sign_out`), setup (`repo`, `models`, `key_saved`, `key_removed`, `sandbox`), `agent.config`, connections (`slack`, `telegram`, `sentry`, `betterstack`, `vercel`, `grafana`, `removed`), `triggers.saved`, `settings.report_to`, `demo.run_started`, `session.created`/`deleted`, `merge.approved`/`rejected`, `chat.inbound`. |
| **Guardrails & Agent (`guardrails`)** | `session_events` (RLS via `withUser`) | `guard_input` verdicts (`PASS` / `DENY` with injection probability or deterministic rule), `integration_query` & chat tool calls, `agent.error`, `agent.stopped`, `turn.rewound`. |
| **Pipeline & Gates (`pipeline`)** | `run_events` | Lifecycle & security events (`run.started`, `run.killed`, `run.aborted`, `run.timed_out`, `run.budget_killed`, `run.crashed`, `run.unsupported`, `agent.finished`, `security.injection_flagged` as `DENY`, `review`, `diagnosis`, `pr.opened`, `pr.merged`, `pr.merge_failed`) plus failed security scans (`gitleaks`, `semgrep`, `osv`, `trivy`) and failed `verify` gates. |
| **Webhooks (`webhooks`)** | `webhook_events` | Signature-verified GitHub webhook deliveries with `ALLOW`/`INFO` verdicts, `active`/`ignored`/`superseded` status, reason, and `redeliveries` count. |

- **Inspection & Export:** Supports per-stream tabs with counts, full-text search (actions, actors, targets, run/chat IDs, `#seq`, SHA-256 hashes), verdict (`PASS`, `ALLOW`, `INFO`, `FAIL`, `DENY`) and source filters, time/`#seq` sorting, a slide-over **Inspect drawer** displaying full `hash`, `prevHash`, redacted JSON payload, and one-click deep links (`Open pipeline run` -> opens `RunSheet`, `Open chat thread` -> `/home?chat=...`), plus filtered CSV export both client-side and via `GET /api/audit/csv` ([csv/route.ts](src/app/api/audit/csv/route.ts)).
