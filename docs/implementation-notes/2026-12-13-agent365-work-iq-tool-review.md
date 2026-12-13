# 2026-12-13 — Agent 365 Step 5b2: Work IQ tool review with the reviewer's sign-in

**Commit:** see the pull request for #6340 (5b2).

## Design

Work IQ answers only a person's delegated Microsoft token. The external-tool
catalogue and its pinning, though, read a server's `tools/list` with the
connection's stored credential. That cannot work for Work IQ, and must not:
a stored credential would be the workspace acting as nobody.

```
External tools page ── POST work-iq-review?connectionId ──► sealed flow (purpose TOOL_REVIEW)
        ▲                                                         │
        │                                     Microsoft sign-in (customer's app, Work IQ scope)
        │                                                         ▼
        └─ ?workiqtools=<outcome> ◄── 5a callback ── exchange code → check own account
                                                     → tools/list once (Bearer, not kept)
                                                     → Agent365WorkIqToolCatalogue (15 min, encrypted)
catalogue GET / approve ── Work IQ? ──► read the kept list, or 409 WORK_IQ_TOOLS_NOT_READ
```

A Work IQ server is an ordinary `mcp-server` connection whose URL host is
`workiq.svc.cloud.microsoft`. That host is what every check reads; there is no
new configuration field.

## Files

| File | Role |
| --- | --- |
| `providers/microsoft-agent-365/work-iq-server.ts` | The host, resource, scope and audiences; `isWorkIqServerUrl` |
| `providers/microsoft-agent-365/work-iq-flow.ts` | The flow now names its purpose (RUN / TOOL_REVIEW) and connection |
| `integrations/mcp/token.ts`, `mcp-server-provider.ts` | A Work IQ URL is never sent a stored credential; the Test says why |
| `usecases/agent-365-work-iq-tool-review.ts` | Start, complete, read and sweep the kept list |
| `usecases/external-mcp-tools.ts` | The catalogue reads the kept list for Work IQ; runs skip Work IQ |
| `api/t/[slug]/admin/agents/external-tools/work-iq-review/route.ts` | Starts the reviewer's sign-in |
| `api/integrations/agent-365/work-iq/callback/route.ts` | Dispatches on the flow's purpose |
| `agents/external-tools/WorkIqToolReviewPanel.tsx` | The sign-in prompt, the list's age and the outcome |
| migration `20261213190000_agent365_work_iq_tool_catalogue` | The table, the 15-minute CHECK, RLS |

## Decisions

- **Keep the list, not the token** (owner decision). One sign-in, one
  `tools/list` read, definitions kept for 15 minutes so the reviewer can
  approve several tools. Runs still compare live definitions against pins.
- **The customer's sign-in app asks Work IQ's scope directly** (owner
  decision). The reviewer's token is not exchanged through an agent identity,
  because reviewing a tool list is not an agent's act. The app needs Work IQ's
  delegated permissions and consent; a missing consent is the
  `consent_required` outcome.
- **One callback, two purposes.** The customer's app has one redirect URI.
  The sealed flow carries the purpose; a cookie from before the field reads as
  a run sign-in, which is what it was.
- **Recognised by host, refused centrally.** Putting the refusal in
  `authorizationFor` covers every path that would send a connection secret,
  including ones added later.
- **The step was re-split.** Pinning needs a delegated token before any read
  can run, so 5b2 is the connection and review; 5b3 is reads in a run on the
  on-behalf-of token plus the admission claim; 5b4 is writes.
