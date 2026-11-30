---
name: vercel-deployments
description: Read Vercel projects, deployments, build logs, and runtime errors and logs. Use for a failed deploy, production errors, or what is deployed where.
metadata:
  rox-app: vercel
---

# Vercel deployments

## Steps
1. Find IDs first when you do not have them: `list_teams`, then `list_projects` with the teamId.
2. Failed deploy: `list_deployments` with state ERROR, then `get_deployment_build_logs`.
3. Production errors: `get_runtime_errors` first, then `get_runtime_logs`. Runtime data goes back at most 7 days.

## Edge cases
- A call refused for a team's scope (403, "re-authenticate to this scope"): call `authorize_team_access` (or `authorize_team_sso`) with that teamId and give the user the link it returns, as [Approve Vercel team access](link). Do not retry before they approve.
