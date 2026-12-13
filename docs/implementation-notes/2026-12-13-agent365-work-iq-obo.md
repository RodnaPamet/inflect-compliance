# 2026-12-13 — Agent 365 Step 5b1: the Work IQ on-behalf-of exchange

## Design

Work IQ takes only a delegated token: the member is the subject, the agent
identity the actor. `workIqTokenForRun(ctx, runId)` produces one for a run:

```
one tenant-scoped read ─┬─ the run's held member token (5a's row: token, oid)
                        ├─ WorkflowRun.agentId
                        └─ that agent's AgentEntraIdentity (ACTIVE, entraAppId)
readAgent365Connection(identity.connectionId)   same Entra tenant + blueprint?
requestWorkIqOboToken
  hop 1  blueprint  client_credentials, scope api://AzureADTokenExchange/.default,
                    fmi_path = agent app id                        → T1
  hop 2  agent      jwt-bearer, client_assertion = T1,
                    assertion = member token, requested_token_use = on_behalf_of,
                    scope = api://workiq.svc.cloud.microsoft/.default → token
  check  scp + oid present, aud ∈ {URI, app id}, oid = member, appid/azp = agent,
         tid = tenant
```

Nothing is stored. No transaction is held across the two calls to Entra.

## Files

| File | Role |
| --- | --- |
| `providers/microsoft-agent-365/entra-token-exchange.ts` | The token endpoint, the bounded `safeFetch` request, the blueprint hop and the issued-claims reader, shared by the exporter and Work IQ. |
| `providers/microsoft-agent-365/observability.ts` | Now uses the shared module; behaviour unchanged (its transport test passes as it was). |
| `providers/microsoft-agent-365/work-iq-obo.ts` | The on-behalf-of hop and the check on the issued token. |
| `usecases/agent-365-work-iq.ts` | `workIqTokenForRun`: reads the run, the identity and the connection, then exchanges. |

## Decisions

- **No claim at admission yet.** The plan put the admission claim in 5b. It
  moves to 5b2, beside the Work IQ connection that consumes the token, so no
  run claims (and so erases at settle) a member's sign-in before anything can
  use it.
- **Both audiences are accepted.** Microsoft documents Work IQ's resource URI
  and its application id, but no source says which one Entra writes as `aud`
  in the issued token, so either passes and anything else is refused.
- **The connection must still be the identity's.** An identity is made through
  one connection; if that connection now names another Entra tenant or
  blueprint, the exchange is refused (`CONNECTION_NOT_THE_IDENTITYS`) rather
  than sending the member's token to a directory the identity is not in.
- **The issued token is checked even though Entra minted it for us.** The
  checks cost nothing and turn a misconfigured app registration, or a token
  for the wrong subject, into a named refusal instead of a call to Work IQ
  made in somebody else's name.
- **Refusals are codes, never Microsoft's text.** `AADSTS…` descriptions are
  not carried; the hop that failed is named (`BLUEPRINT_TOKEN_REFUSED`,
  `ON_BEHALF_OF_REFUSED`), and a 429 or an outage is transient.
