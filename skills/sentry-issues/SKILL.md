---
name: sentry-issues
description: Find and explain Sentry issues, errors, spikes and releases in the connected project. Use for what is failing, what is new or spiking, one issue's stack trace, or what was deployed.
metadata:
  rox-app: sentry
---

# Sentry issues

The org and project are already set: never ask for them.

## Steps
1. "What is failing": `search_issues` with `is:unresolved` and a `period`.
2. One issue: `get_issue_details`, then `get_event_stacktrace` or `search_issue_events`.
3. Events over time: `search_errors`, `search_logs`, `search_traces`.
4. "What was deployed": see [releases](references/releases.md).

## Edge cases
- Sentry has no "spike" field. For spikes, read [spikes](references/spikes.md).
- For query terms and time windows, read [search syntax](references/search-syntax.md).
