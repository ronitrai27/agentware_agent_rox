# Rox: agent card

| | |
| --- | --- |
| **What** | Autonomous, self-hosted first responder: reproduces production and CI failures in a sandbox, fixes them with proof, and asks a human to merge |
| **Track** | Developer Workflow (Agentware 2026) |
| **Autonomy** | Fully autonomous from trigger to pull request; a human approves every merge |
| **Inputs** | GitHub pull requests and failed CI, Sentry issues, Better Stack incidents, chat (web, Slack, Telegram) |
| **Outputs** | Pull request on `rox/fix-*`, a report in Slack or Telegram, a merge approval request, the full trace |
| **Trap Pack** | 4 of 4 pass, see [tests/trap-pack/RESULTS.md](tests/trap-pack/RESULTS.md) |

Full design: [Architecture.md](Architecture.md) · Safety spec: [SAFETY.md](SAFETY.md).

**Demo vs Live mode:** Quick Judge Mode proves the real pipeline locally on `tests/app/demo-app`, while **Live mode** unlocks Rox on your real production stack. Connect GitHub, Sentry, and Better Stack so real crashes, outages, and failed PRs trigger a sandboxed fix, up to 12 code-selected quality/security/load/fault gates, and a real PR on `rox/fix-*`. Approve or reject the merge directly from **Slack**, **Telegram**, or the **Run sheet** (Rox reports back post-merge with the full trace), and query **Sentry**, **Better Stack**, **Vercel**, and **Grafana** live in chat.

## Architecture

Rox is two agents that share one Postgres database and never call each other.

**1. The pipeline** (`pipeline/`): the autonomous agent. Only triggers start it, never a model or a chat message. Each
run is a durable Temporal workflow and executes inside a fresh sandbox.

```
trigger → prepare → analyse (index, reach, profile) → checks → security hunt
        → [fix loop: investigate → engineer → verify → judge, up to 3 attempts]
        → publish PR → report → wait for human merge approval (up to 24 h)
```

- **Incidents** (Sentry, Better Stack) add `assess` (is this a code bug?) and `reproduce` (write one test that fails
  with the real error) before the fix loop. An incident without a verified fix gets a **diagnosis** in which every
  claim must cite evidence.
- **The fix loop** is a LangGraph graph with specialised sub-agents: Reproducer, Investigator, Engineer, Judge, and a
  security Hunter and Verifier.

**2. The chat agent** (`agent/`): Rox's "brain". It answers questions on the web, in Slack and in Telegram. It reads
what the pipeline recorded and can query connected apps, but it can never start, steer or approve a run.

## Tools

### Chat agent (pre-model guard + 8 read-only tools)

- **Pre-model guard (`checkInput()` in `agent/src/guardrails/input.ts`, called in `agent/src/graph/run.ts`):** Screens every incoming message for prompt injection before any model reads it; blocked messages never reach the LLM.

| Tool | What it does |
| --- | --- |
| `connections_list` | The apps connected to Rox and the triggers that wake it |
| `runs_query`, `runs_get`, `runs_details` | Find runs, read one, or read every step of a run |
| `repo_info` | The connected GitHub repository and its activity |
| `setup_overview` | What the user chose in the setup guide |
| `plan_update` | Shows the user a plan for a multi-step answer |
| `integration_query` | Asks Sentry, Better Stack, Vercel or Grafana one question through a bounded read-only MCP subagent |

### Pipeline sub-agents (inside the sandbox)

| Tool | Used by | What it does |
| --- | --- | --- |
| `list_files`, `read_file`, `outline_file`, `search_code` | all | Read the repository |
| `find_symbol`, `find_references`, `reach` | Investigator, Hunter | Navigate the code index: symbols, callers, affected HTTP routes |
| `edit_file` | Engineer | Change source files (the rules forbid test deletion and dependency, Dockerfile or config changes) |
| `run_typecheck`, `run_tests` | Engineer, Reproducer | Type-check and run tests inside the sandbox |
| `write_test` | Reproducer, Verifier | Write one new test that must fail before the fix |

**Tools that do not exist on purpose:** merge, push to `main`, deploy, shell, arbitrary HTTP, approve.

## Permissions

| Boundary | Enforced by |
| --- | --- |
| No internet from the sandbox | Docker network rules and an egress proxy that allows only the package registry, logging every allow and deny |
| No secrets in the sandbox | Nothing is mounted; tokens stay in the host process |
| No code execution on install | `npm ci --ignore-scripts`; new install scripts that reach the network or the environment fail a supply-chain check |
| Least privilege on the host | Read-only root, non-root user, no privileges, hard CPU, memory, process and time limits; sandbox destroyed after each run |
| Publish only to its own branch | PRs open from `rox/fix-*`; merging needs a human's Approve in the run sheet, Slack or Telegram |
| Spend and time | Per-run cost and time limits and per-day budgets, enforced in the harness |
| Kill switch | One click cancels the workflow at once and destroys the sandbox |
| Untrusted input | PR descriptions never reach the agents; logs, tests and diffs are scanned for instructions aimed at an AI; every chat message passes the input guard |
| Data | Row-level security per user, separate database roles for the web app and the agent, OAuth tokens encrypted with AES-256-GCM |
| Read-only integrations | MCP subagents see only an allowlist of read tools, enforced in code |
| Audit | Hash-chained `audit_events`; every run step in `run_events`, every chat step in `session_events` |

## Models

The user chooses the models in the setup guide; Rox runs on the user's own key, or on the server key in Quick Judge
Mode.

| Role | Model |
| --- | --- |
| Brain (chat agent) | User's choice: OpenAI (GPT-6 Sol, GPT-6 Luna, GPT-5.4 mini, GPT-4.1 mini) or Anthropic (Claude Opus 5.5, Claude Sonnet 5.5) |
| Sub-agents (Reproducer, Investigator, Engineer, Judge, Hunter, Verifier) | User's choice from the same list |
| Decisions (input guard, routing, "is this a code bug", "same error") | OpenAI Decisions API, `gpt-6-luna`: returns probabilities, and code applies the thresholds |
| Home summary (optional) | Groq, `openai/gpt-oss-120b` |
| Trap Pack and demo runs recorded in this repo | `gpt-4.1-mini` for both brain and sub-agents |

## How decisions are made

Models advise; code decides.

- A fix is published only when a test that failed before passes after, every gate passes and the Judge accepts it.
- A security finding counts as **confirmed** only with a test that fails every time.
- The input guard blocks at an injection probability of 0.8 or more. A blocked message never reaches the model.
- A diagnosis claim without an evidence citation is dropped.
- Which checks run is decided from the code index and the change profile, not by a model.

