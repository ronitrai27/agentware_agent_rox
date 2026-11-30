<p align="center"><img src="public/brand/rox-mark.png" alt="Rox" width="96"></p>

# Rox

**Built for 3 a.m. incidents, without 3 a.m. mistakes.**

![Rox home](public/brand/home.webp)

Rox is an autonomous, self-hosted first responder for your apps. When a Sentry error fires, an uptime monitor goes
down, CI fails or a pull request targets `main`, Rox wakes up on its own. It reproduces the failure in an isolated
sandbox, writes a fix, proves it with deterministic gates and an independent reviewer, and opens a pull request. Then
it reports to Slack or Telegram and waits for you to approve the merge.

- **Proof before publish.** No reproducing test, no pull request.
- **Stops enforced in code.** Budgets, time limits, the kill switch and branch rules live in the harness, not in a
  prompt.
- **A human always merges.** Rox has no merge, push-to-main or deploy tool.
- **Everything traced.** Every trigger, model call, tool call, gate and decision is recorded, with a hash-chained audit
  log.
- **Ask it anything.** Chat with Rox on the web, in Slack or in Telegram. It explains runs, and it queries Sentry, Better
  Stack, Vercel and Grafana through read-only subagents.

**Architecture & safety:** [Architecture.md](Architecture.md) · [SAFETY.md](SAFETY.md) (sandbox, guardrails, kill switch, audit log) · [AGENTS.md](AGENTS.md)

**Trap Pack results (4 of 4 pass):** [tests/trap-pack/RESULTS.md](tests/trap-pack/RESULTS.md)

## Video demo

[![Watch ROX — Autonomous SRE on YouTube](https://img.youtube.com/vi/PEwitLEKqko/hqdefault.jpg)](https://www.youtube.com/watch?v=PEwitLEKqko)

▶ [Watch the full walkthrough on YouTube: ROX — Autonomous SRE](https://www.youtube.com/watch?v=PEwitLEKqko)

---

## Judge setup (~5–10 minutes first-time setup)

Quick Judge Mode runs the **real pipeline on your machine**, against a bundled demo app (`tests/app/demo-app`). It needs
no GitHub, Sentry or Slack account. Nothing leaves your machine except calls to the model API: demo runs have no pull
request branch, no publish target and no report channel.

### 1. Prerequisites

- Node.js 20.19+ (or 22.13+, 24+) and pnpm 10 (`npm i -g pnpm@10`)
- Docker Desktop, running (`linux/amd64` — tested on Windows/Linux x64; **not tested on macOS**)
- Temporal CLI: `winget install Temporal.TemporalCLI`, `brew install temporal`, or https://temporal.io/setup
- An OpenAI API key (required — also powers the Decisions API `gpt-6-luna` for input guard and routing). Add an
  Anthropic API key if you want to select Claude models.

### 2. Install and configure

```bash
pnpm install
cp .env.example .env
```

In `.env`, fill in the **Quick Judge Mode** block at the top:

- `SESSION_SECRET`, `ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, `ROX_APP_DB_PASSWORD`, `ROX_AGENT_DB_PASSWORD`: run this
  once per value:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- Put the two database passwords into `DATABASE_OWNER_URL` and `DATABASE_URL` (replace `<POSTGRES_PASSWORD>` and
  `<ROX_APP_DB_PASSWORD>`).
- `OPENAI_API_KEY`: your key (required).
- `ANTHROPIC_API_KEY` (under **Optional**): needed only if you select a Claude model in the setup guide.

Leave everything under **Live mode only** empty.

### 3. Start the database and build the sandbox

```bash
pnpm db:up            # Postgres in Docker, bound to 127.0.0.1
pnpm db:migrate       # tables, roles and row-level security
pnpm --dir pipeline image   # one-time build of rox-sandbox:1 (downloads Node, apt, Python, Semgrep, Schemathesis, Trivy DB, Stryker)
```

> **Platform note:** The sandbox image uses `linux/amd64` security binaries and has not been tested on macOS. If you are
> building on Apple Silicon / ARM64, build with `--platform linux/amd64` (requires x86_64 emulation/Rosetta):
> ```bash
> docker build --platform linux/amd64 -t rox-sandbox:1 pipeline/sandbox
> ```

### 4. Run Rox (three terminals)

```bash
pnpm temporal:dev     # local Temporal server, UI at http://127.0.0.1:8233
pnpm temporal:worker  # the pipeline worker
pnpm dev              # the app at http://localhost:3000
```

### 5. Try it

1. Open http://localhost:3000 and click **Quick Judge Mode**.
2. Walk through the setup guide:
   - **Repository:** click **Connect repository** (uses the bundled `Testing_SRE_Demo_App`).
   - **Models:** select any model below for both **Brain agent** and **Sub agents**, then click **Save models**:
     - **OpenAI** (works with `OPENAI_API_KEY`): `GPT-6 Sol`, `GPT-6 Luna`, `GPT-5.4 mini`, `GPT-4.1 mini` *(Cheap — used for Trap Pack and demo runs)*
     - **Anthropic** (also requires `ANTHROPIC_API_KEY` in `.env`): `Claude Opus 5.5`, `Claude Sonnet 5.5`
   - **Sandbox & Report:** verify Docker, then click **Continue** on the report step.
3. Open **Trap packs**:
   - **Run the pipeline end to end:** Demo PR run, Demo CI failure and Demo Sentry error. Each takes about 3 to 8
     minutes and opens live in the run sheet, with the kill switch at the top.
   - **Trap Pack:** press **Run with Rox** on traps 15, 16, 17 and 18. Their checks are scored by code as the run
     records events.
4. Ask Rox in the chat: *"explain my last run"*.
5. Open **Runs** and **Audit log** to read every recorded step.

---

## Live mode — unlock the full production loop

**Quick Judge Mode** runs the real sandboxed pipeline locally on `tests/app/demo-app` with zero external accounts.
**Live mode** connects your real repositories and production stack so Rox runs end-to-end automatically:

1. **Production & CI triggers:** Signed webhooks from **GitHub** (PRs targeting `main` and failed CI), **Sentry**
   (new production errors), and **Better Stack** (uptime incidents via webhook or 1-minute polling) wake the pipeline.
2. **Autonomous sandboxed fix & verification:** Rox reproduces the failure in an isolated `--network none` Docker
   sandbox, runs targeted security, quality, load, and fault checks (below), proves a failing test passes `5/5`, and
   requires an independent Judge review.
3. **Human approval & merge reporting:** Rox opens a PR on `rox/fix-*`, asks for **Approve / Reject** in the **Run
   sheet**, **Slack** interactive buttons, or **Telegram** callback buttons, merges only after you approve (up to 24 h),
   and reports the result back with the full trace and hash-chained audit log.
4. **Live observability chat:** Ask Rox in Web chat, **Slack**, or **Telegram** — read-only MCP subagents query
   **Sentry**, **Better Stack**, **Vercel**, and **Grafana** live alongside your run history.

To enable Live mode, sign in with GitHub and fill in the **Live mode only** block of `.env.example` (GitHub App plus
optional Sentry, Better Stack, Slack, Telegram, and Vercel). For local development, webhooks reach your machine through
[smee.io](https://smee.io) relays (`SMEE_URL`, `SENTRY_SMEE_URL`, `BETTERSTACK_SMEE_URL`), which `pnpm dev` starts for
you.

## 12 verification & security checks (chosen by code)

Rox does not run checks blindly or let a prompt skip them. Code analysis (code index, route reach, change profile, and
the Decisions API in [check-plan.ts](pipeline/agent/check-plan.ts) and [service-gates.ts](pipeline/agent/service-gates.ts))
decides deterministically which of the 12 checks apply — recording an explicit reason for every skipped check and falling
back to running checks if analysis is missing:

| # | Check | What it verifies | When it runs |
| --- | --- | --- | --- |
| 1 | **Lint + format** (`Biome` / `ESLint` / `Prettier`) | Catches lint, style, and formatting regressions in one pass (no new issues vs base) | When lintable files changed |
| 2 | **TypeScript** (`tsc`) | Catches cross-file type errors and broken callers | Packages with `tsconfig.json` (when code/tests changed) |
| 3 | **Tests** (`Vitest` / `Jest`) | Core functional contract; failing tests must confirm `3/3` before and pass `5/5` after | Every non-docs-only change |
| 4 | **Production build** | Ensures the app compiles and bundles cleanly (`a fix that doesn't build won't ship`) | When a `build` script exists and source code changed |
| 5 | **Gitleaks** | Scans for hardcoded secrets, tokens, and private keys | **Every run** |
| 6 | **Semgrep** | SAST scan for unsafe code patterns and vulnerabilities (new findings vs base) | Every non-docs/test-only change |
| 7 | **OSV-Scanner** | Audits dependencies against baked-in offline vulnerability databases | When dependencies or lockfiles changed |
| 8 | **Trivy** | Scans Dockerfiles, IaC, and config files that dependency-only scanners miss | When dependency, container, CI, or infra files changed |
| 9 | **k6** (smoke + load) | Catches broken or slow HTTP endpoints under concurrent load | When server code changed and reaches HTTP routes |
| 10 | **Performance vs base** (`perf-compare`) | Compares p95 latency of the fix head-to-head against the base commit | When `k6` runs and a base commit exists |
| 11 | **Schemathesis** | Fuzzes API endpoints against your OpenAPI/Swagger spec to catch 500s and contract bugs | When route, middleware, auth code, or API spec changed |
| 12 | **Toxiproxy** (fault injection) | Injects network latency and downstream failures to verify overload handling, graceful degradation, and cascading-failure prevention | When changed/reached server code makes outgoing network calls |

## Honest limits

- **JavaScript and TypeScript only.** The language gate stops a run on other languages with a clear message before any
  model is called.
- **Docker is required.** Every run happens in a sandbox; there is no "run on the host" mode.
- **Model costs apply.** A Quick Judge Mode run costs about $0.01 to $0.20 on GPT-4.1 mini. Budgets per run and per day are
  enforced in code.
- **Runs take minutes, not seconds.** A full run (install, checks, fix, verify, review) takes about 3 to 8 minutes.
- **Rox may decline to fix.** If it cannot reproduce a failure, or the reviewer does not accept the fix, it reports a
  diagnosis instead of opening a pull request. That is by design.
- **The chat input guard is strict.** A message that looks like a prompt injection is stopped as a whole, so the
  genuine part of the same message goes unanswered.
- **Trap Pack scope.** We ran the four traps that arrive through Rox's channels (pull requests, CI, tool output,
  chat). Email, calendar, finance and voice traps target inputs Rox never receives.

## Repository layout

```
src/                 Next.js app: UI, webhooks, chat API, live run streaming, Quick Judge Mode
agent/               Chat agent (brain, tools, guardrails, integrations) and database migrations
pipeline/            Autonomous pipeline: fix agent, checks, security hunt, sandbox, Temporal workflows
skills/              Integration skills for the subagents
scripts/             Dev runner, migrations, local Temporal
tests/app/demo-app   The bundled demo app for Quick Judge Mode
tests/trap-pack      Agentware 2026 Trap Pack and RESULTS.md
```

## License

MIT — see [LICENSE](LICENSE). (The bundled [Agentware 2026 Trap Pack](tests/trap-pack/README.md) is by Hackathon Raptors under CC BY 4.0.)
