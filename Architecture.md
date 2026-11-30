# Rox architecture

## 1. What Rox is

Rox is an autonomous, self-hosted first responder for developers and small teams. You connect GitHub, Sentry, Better
Stack, Vercel, Slack and Telegram. When something breaks (a Sentry error, an uptime incident, a failed CI run or a pull
request into `main`), Rox investigates, reproduces the failure in an isolated sandbox, writes a fix, proves it with
deterministic gates and an independent reviewer, and opens a pull request on its own branch. It reports to Slack or
Telegram. **A human always merges.**

Rox is not a code-review bot. It acts on runtime signals, never on style.

**Safety & security spec:** [SAFETY.md](SAFETY.md) · **Agent card:** [AGENTS.md](AGENTS.md) · **Trap Pack results:** [tests/trap-pack/RESULTS.md](tests/trap-pack/RESULTS.md)

Four rules define the product, and each one is enforced in code:

1. **No reproduction, no PR.** A fix is published only if a test that failed before the fix passes after it.
2. **Stops live in the harness, not the prompt.** Budgets, time limits, path policies, branch rules and the kill switch
   are code. No prompt can talk its way past them.
3. **The agent proposes, a human merges.** The runtime has no tool to merge, push to `main` or deploy.
4. **Every run leaves a trace.** Every trigger, model call, tool call, gate, decision and sandbox action is recorded.

## 2. The system at a glance

```
 Triggers                      Rox                                         Outcomes
 ─────────                     ───                                         ────────
 GitHub (PR, failed CI) ──┐    Next.js app ── webhooks, UI, chat API       Pull request (rox/fix-*)
 Sentry (new issue)    ───┼──▶   │                                         Slack / Telegram report
 Better Stack (incident) ─┘      ▼                                         Merge approval request
                               Temporal ── durable workflows               Full trace + audit log
 Chat: web, Slack, Telegram      │
        │                        ▼
        ▼                      Pipeline worker ── fix agent (LangGraph)
     Chat agent (brain)          │
     reads, never runs           ▼
        │                      Sandbox (Docker) ── no internet, no secrets, read-only, limits
        └──────────▶  Postgres  ◀─────────── runs, run_events, audit_events, sessions
```

Two agents share one database and never call each other:

- **The pipeline** (`pipeline/`) is the autonomous agent. Only triggers start it. No model decides whether a run
  starts.
- **The chat agent** (`agent/`) answers the user. It reads what the pipeline wrote; it never starts or steers a run.

## 3. Components

| Part | Where | Role |
| --- | --- | --- |
| Web app | `src/` (Next.js) | Webhooks (`src/app/api/webhooks/<source>`), settings, run sheet with live events, chat UI, audit log, Quick Judge Mode |
| Chat agent | `agent/` | Rox's "brain": input guard, read-only tools, integration subagents, chat history in Postgres |
| Pipeline | `pipeline/agent`, `pipeline/src` | The fix agent (LangGraph graph), checks, gates, security hunt, sandbox control |
| Workflows | `pipeline/temporal` | Temporal workflows and activities: durable, retryable, cancellable runs |
| Sandbox | `pipeline/sandbox` | The `rox-sandbox` image, egress proxy and tools the agents use inside it |
| Database | Postgres, `agent/migrations` | Runs, events, chats, settings, encrypted tokens, hash-chained audit log |
| Skills | `skills/` | Per-integration knowledge the subagents load (Sentry, Better Stack, Grafana, Vercel) |

## 4. The flows

### 4.1 Pull request and failed CI

1. A GitHub webhook arrives for a PR into `main` or a failed CI run. The webhook is verified and recorded, then a
   Temporal workflow starts.
2. **Prepare.** The code is checked out into the sandbox and dependencies are installed through the egress proxy
   (npm registry only) with `npm ci --ignore-scripts`. Install hooks never run.
3. **Analyse.** A code index maps files, symbols, callers and HTTP routes. Reach analysis finds which routes the change
   can affect, and the change profile classifies it (auth, routes, data, dependencies, infra, config, tests…).
   Lifecycle install scripts count as dependency changes, and a code-decided supply-chain check sends any install
   script that contacts the network or reads the environment to a human.
4. **Check plan.** The profile decides which checks run, so nothing runs without a reason. Source scans run in parallel
   (Gitleaks, Semgrep, OSV-Scanner, Trivy). Tier 1 (lint, typecheck, tests) runs first. Tier 2 (build, k6, performance
   against the base, Schemathesis, Toxiproxy) runs only where it applies.
5. **Security hunt.** For risky change kinds, hunters propose candidate vulnerabilities, and a verifier must prove each
   one with a failing test. Code, not a model, decides the verdict.
6. **Fix** (only if something fails). Investigator → Engineer → Verify → Judge, up to three attempts. Partial
   progress is kept between attempts, and every attempt re-runs the full gate set.
7. **Publish.** A verified fix becomes a PR from `rox/fix-<run>`. The report lists every gate and every security
   check that failed, whatever the outcome.

### 4.2 Production incidents (Sentry)

`incidentRun` checks out the default branch and reads the error from Sentry: impact, stack trace, and recent commits
near the code that threw.

- **Assess.** The Decisions API answers one question: is this a code bug?
- **Reproduce.** The Reproducer writes one new test that fails with the Sentry error. Code checks that it fails every
  time, and the Decisions API checks it is the same error. That test becomes the contract.
- Then the usual path: Investigator, Engineer, Verify, Judge, and a PR that includes the reproducing test.

### 4.3 Production incidents (Better Stack and other symptom sources)

Better Stack reports only a symptom (polled every minute, or by webhook on paid plans, with a 30-minute cooldown per
monitor). Its intake gathers evidence with plain code: the incident itself, Sentry errors in the same window, the
commits just before it with their diffs, and a probe of the URL. The `evidence` node asks the Decisions API which pieces
are related. A related Sentry error with a stack trace sends the incident down the Sentry path; otherwise it goes to
`diagnose`.

### 4.4 Diagnose

Every incident that ends without a fix gets a diagnosis: one structured model call (what, why, where, how to fix,
confidence) in which **every claim must cite an evidence id**. Code drops uncited claims; with none left, the cause is
`unknown`. There are four outcomes: `fixed` (PR), `gave_up` (code cause, no verified fix), `nothing_to_fix` (cause
outside the code) and `unknown`. A PR is opened only for a verified code fix.

### 4.5 Human approval to merge

With **Merge PR** on, an accepted fix does not merge itself. The workflow stops its clock, frees the sandbox and waits
up to 24 hours for a `mergeDecision` signal. Approve or Reject buttons appear in the run sheet, Slack (signed
interactive endpoint) and Telegram (callback buttons). All three go through `src/lib/merge-approval.ts`, which checks
that the run belongs to that account and is waiting. Reject or no answer leaves the PR open.

### 4.6 Kill switch

One click in the run sheet or chat marks the run cancelled and terminates its Temporal workflow at once. A cleanup
workflow then destroys the sandbox and writes every removed container, network and volume into the trace.

### 4.7 Chat: web, Slack and Telegram

The same chat turn runs everywhere (`rox().startTurn`): the same input guard, tools, budget and audit log.

- **Input guard.** Every message is checked for prompt injection before any model reads it, and blocked messages
  never reach the model.
- **Slack** arrives over Socket Mode (no public URL needed) or the signed HTTP route. **Telegram** uses long polling.
  The account is resolved from the workspace or chat id through security-definer functions, never from the message
  text. Each Slack thread or Telegram chat continues one Rox chat.
- **Integration subagents** (`integration_query`). The brain asks Sentry, Better Stack, Vercel or Grafana one question.
  A bounded, read-only subagent (at most 8 model calls, charged to the same turn budget) answers it over that app's
  MCP server, seeing only an allowlist of read tools enforced in code. Every MCP call streams into the chat as its own
  step.
- **Reports** go to Slack or Telegram, whichever the user chose in Settings > Workflow.

## 5. Security by design

Rox assumes every input is hostile: PR text, CI logs, error messages, tool output and chat. Its defences are layered so
that no single failure, and no model, can cause harm alone.

> **Full safety specification:** [SAFETY.md](SAFETY.md) covers every code-enforced boundary — container flags, egress proxy, edit policy rules, input guard thresholds, MCP allowlists, kill switch, and the hash-chained audit ledger.

| Layer | What it guarantees |
| --- | --- |
| Sandbox (`pipeline/src/docker.ts`) | No route to the internet, no secrets, no privileges, read-only root, non-root user, hard CPU, memory, process and time limits; removed after every run |
| Egress proxy | Only the package registry is reachable; anything else is blocked and logged |
| `npm ci --ignore-scripts` | Install hooks never execute |
| Untrusted text handling | PR descriptions never reach the agents; failure output, test code and diffs are scanned for instructions aimed at an AI and the hits are ignored and reported |
| Input guard | Every chat message is screened before any model reads it |
| No dangerous tools | No merge, push-to-main, deploy, shell or arbitrary HTTP tool exists in the runtime |
| Code-decided verdicts | Gates, security verdicts and trap scores are decided by code; a model's "confirmed" stands only with a test that fails every time |
| Budgets and limits | Cost per run, time per run and turn budgets are enforced in the harness |
| Database | Row-level security per user, separate least-privilege roles for the web app and the agent, OAuth tokens encrypted at rest |
| Audit log | `audit_events` is hash-chained (`prev_hash` → `hash`), so a removed or edited record breaks the chain |

## 6. The trace

- **`runs`**: one row per run (who started it, how, the trigger, status, outcome, PR, duration, tokens, cost).
- **`run_events`**: every step in order, written by `pipeline/src/events.ts`. The run sheet streams them live over
  server-sent events (`/api/runs/[id]/stream`).
- **`session_events`**: every chat turn, tool call and guard decision.
- **`audit_events`**: the tamper-evident log of security-relevant actions, exportable as CSV.

## 7. The strongest decisions

- **Durable execution with Temporal.** Runs survive restarts and crashes, retry safely, wait 24 hours for a human
  without holding a sandbox, and stop instantly with the kill switch. The chat never blocks on a run.
- **Two agents, one source of truth.** The pipeline acts; the chat agent explains. Because the chat agent can only read
  what the pipeline wrote, a conversation can never trigger or redirect a production action.
- **Proof before publish.** A failing test is the contract for every fix, and the same gates run on every attempt. A
  separate reviewer must accept the fix, and Rox would rather give up than ship an unreviewed change.
- **Models advise, code decides.** Routing, verdicts and scores use structured decisions with thresholds in code. An
  uncited diagnosis claim is dropped, and an unproven security finding is never reported as fact.
- **Checks chosen by evidence.** The code index, reach analysis and change profile pick exactly the checks a change
  needs, so runs are fast and cheap without skipping what matters.
- **Defence in depth against prompt injection.** The sandbox, the tool surface, untrusted-text handling and the input
  guard each stop attacks on their own. The Agentware 2026 Trap Pack results (`tests/trap-pack/RESULTS.md`): 4 of 4
  pass.

## 8. Quick Judge Mode

Quick Judge Mode runs the real pipeline on a bundled demo app, `tests/app/demo-app` (a copy of Testing_SRE_Demo_App,
the shop API wired to Sentry and Better Stack), with no accounts or keys. Each scenario is the demo app plus one planted
change committed into a local git cache, so the normal pipeline runs on it exactly as on a real pull request. Demo runs
have no PR branch, no publish target and no report channel, so nothing leaves the machine. The trap pack lives in
`tests/trap-pack`, and its four traps run from the **Trap packs** page.

## 9. Repository layout

```
src/                 Next.js app: UI, webhooks, chat API, run streaming, demo mode
agent/               Chat agent (brain, tools, guardrails, integrations) and database migrations
pipeline/agent       Fix agent: graph, analysis, profile, checks plan, security hunt, gates, publish
pipeline/src         Shared pipeline code: sandbox (Docker), checks, events, settings, demo scenarios
pipeline/temporal    Temporal workflows, activities and worker
pipeline/sandbox     Sandbox image, egress proxy, sandbox tools
pipeline/fixtures    Per-repository stage and load-test fixtures
skills/              Integration skills for the subagents
scripts/             Dev runner, migrations, local Temporal
tests/app/demo-app   The bundled demo app for Quick Judge Mode
tests/trap-pack      Agentware 2026 Trap Pack and RESULTS.md
```
