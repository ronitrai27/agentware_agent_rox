# AgentWatchdog

An autonomous first responder for production incidents. A production signal arrives, the agent investigates, reproduces the bug in a sandbox, writes and verifies a fix, opens a PR on its own branch, files a Linear issue and reports to Slack. Humans merge.

Read [Architecture.md](Architecture.md) before changing anything in `agent/`. The agent is one LangGraph graph that runs inside the Next.js server.

## Layout



## Commands



## Rules

