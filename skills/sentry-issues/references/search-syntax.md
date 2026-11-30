# Search syntax

`search_issues` takes natural language or Sentry issue search syntax.

| Term | Meaning |
| - | - |
| `is:unresolved` | Still open |
| `level:error` | Errors only |
| `firstSeen:-24h` | New in the last day |
| `lastSeen:-24h` | Active in the last day |
| `release:latest` | In the newest release |
| `environment:production` | Production only |
| `userCount:>100` | Affects more than 100 users |

Relative times use a minus: `-24h`, `-7d`. When the tool has a `period` argument, use it for the window instead of dates in the query.
