# 2026-12-13 — Agent 365 telemetry: the exporter (Step 3b)

**Commit:** see the pull request for #6338 (Step 3b).

## Design

```
every 2 min  agent-365-telemetry-export
  for each PENDING row due (≤ 50):
    claim        updateMany … status PENDING, nextAttemptAt ≤ now → attempts+1, lease 10 min
    re-check     opt-in on? identity ACTIVE?            else CANCELLED
    token        blueprint secret ─fmi_path─► T1 ─client_assertion─► agent token
                 held to: aud = observability app, no scp, appid = agent, tid = tenant
    eligibility  GET …/eligibility   enabled:false → NOT_ELIGIBLE; 503 → retry
    build        stored rows → guardEgress per text → OTLP JSON (≤ 900 KB per request)
    post         POST …/otlp/agents/{agentAppId}/traces
    settle       per-sink answer → SENT | REJECTED | REFUSED | NOT_ELIGIBLE; transient → back-off → FAILED
```

The span tree is one `invoke_agent` root (the run's input and summary), one
`chat` per `AiDecisionLog` row whose `sessionRef` is the run (model, provider,
tokens, latency, the reply's bounded summary), and one `execute_tool` per
`TOOL_CALL` step (its arguments). Trace and span ids are derived from the run
and row ids, so a retry sends the same ids.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/integrations/providers/microsoft-agent-365/observability.ts` | Token hops, eligibility, POST, per-sink classification |
| `src/lib/agentic/agent365-otlp.ts` | Pure: facts → OTLP JSON requests |
| `src/app-layer/usecases/agent-365-telemetry-export.ts` | The sweep: claim, re-check, build, send, settle |
| `src/app-layer/jobs/agent-365-telemetry-export.ts` | The job, scheduled every two minutes |
| `src/app-layer/usecases/agent-365-telemetry-setting.ts` | The 30-day tally and latest problem for the owner's section |

## Decisions

- **Send what's kept (owner, 2026-12-13).** Inflect stores a model call's
  digest and a bounded reply, never the prompt, and a tool's arguments, never
  its result. The prompt and the result go as `[not retained by Inflect;
  sha256:…]`, so a reader in Defender sees that something was there and can
  match it against Inflect's record, and nothing is reconstructed. No engine
  changed and nothing new is stored.
- **SENT means a sink sent.** The service answers 200 and then reports each
  sink. "Every sink sent" would never be true for a customer without Sentinel,
  so the rule is: rejected anywhere is REJECTED, otherwise one sink that sent is
  SENT, and no sink that sent (`not_routed`) is NOT_ELIGIBLE with the sink's
  reason. A body with no readable sink is REJECTED (`UNREADABLE_RESPONSE`),
  never assumed delivered.
- **The final token is checked before it is sent.** A token for another
  audience, a delegated token, or one for another agent or tenant is refused:
  we only send what we asked for.
- **Microsoft's words never land.** Refusals are Inflect codes; a sink reason is
  kept only as a short snake_case code, upper-cased; the correlation id only when
  GUID-shaped.
- **Every write is conditional on PENDING.** A turn-off that cancels a row while
  it is in flight wins, and the sweep reports it as skipped.
- **The re-check reads the opt-in, not the trigger's decision.** The trigger
  queued under the opt-in in force then; the row is sent only under the opt-in
  in force now.
- **Six attempts, back-off 1 min → 4 h.** Telemetry for a reviewer, not an
  alarm: a long Microsoft outage ends as FAILED with the transient reason, and
  the owner's section counts it.
- **The missing OtelWrite role is named.** It is the most likely set-up
  mistake (identities Step 2 creates need the app role granted by an
  administrator), so the owner's section says which permission to grant.
