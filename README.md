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

## Live mode

Live mode connects your own GitHub repositories and apps. It needs a GitHub App and the keys in the **Live mode only**
block of `.env.example`: Sentry, Better Stack, Slack, Telegram and Vercel are each optional. For local development,
webhooks reach your machine through [smee.io](https://smee.io) relays (`SMEE_URL`, `SENTRY_SMEE_URL`,
`BETTERSTACK_SMEE_URL`), which `pnpm dev` starts for you.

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
