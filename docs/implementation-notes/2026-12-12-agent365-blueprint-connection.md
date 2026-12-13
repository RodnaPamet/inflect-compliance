# 2026-12-12 — Agent 365 step 1: the blueprint connection

## Design

A new integration provider, `microsoft-agent-365`, holds the customer's own
Entra agent identity blueprint: tenant id, client id, client secret (owner
decision 1 of `docs/microsoft-agent-365-integration-design.md`). It runs no
check. Its Test is one client-credentials token request for Microsoft Graph,
the request Microsoft documents for a blueprint creating agent identities,
and then a read of three claims of the token it is given:

- `tid` must be the configured tenant;
- `appid` (v1) or `azp` (v2) must be the configured client id;
- `roles` must include `AgentIdentity.CreateAsManager`, the Graph application
  permission that lets a blueprint create, read, update and delete the agent
  identities it is the parent of.

A token whose claims cannot be read is `PERMISSION_UNCONFIRMED`, refused.
Entra's refusals are classified from the RFC 6749 `error` and the numeric
`error_codes` only; Entra's description text is never shown.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/integrations/providers/microsoft-agent-365/index.ts` | Provider, probe, claim reader |
| `src/app-layer/integrations/config-schema.ts` | `ENTRA_GUID_SHAPE`; GUID rules for both fields |
| `src/app-layer/integrations/bootstrap.ts` | Registration |
| `src/lib/observability/integration-metrics.ts` | `agent365.validation.outcome` counter |
| `src/lib/integrations/provider-labels.ts`, `messages/{en,bg}.json` | Catalogue name and field text |
| `docs/sub-processors.md` | Inventory row and section |
| `tests/unit/microsoft-agent-365-provider.test.ts` | The Test over a faux `safeFetch` |

## Decisions

- **Claims read, not verified.** The token was just issued to us over TLS by
  the endpoint we addressed, in answer to our own credential, and nothing is
  authorised on it; it is a configuration report. Graph access tokens are not
  meant to be verified by clients. The module header says this reader must
  never be used to decide who somebody is.
- **No Graph call in the Test.** A blueprint holding only
  `AgentIdentity.CreateAsManager` cannot read applications or service
  principals, so a Graph read would fail for a correctly set-up blueprint. The
  permission is visible in the token itself.
- **GUIDs only.** The tenant id is interpolated into the token URL path, so a
  domain name (`contoso.onmicrosoft.com`) is refused too: Step 3's observability
  URL needs the GUID anyway.
- **Generic form, not a card.** Unlike the Anthropic workspace, there is no host
  field to hide and no engine switch gating the provider, so the generic
  connection form renders it from the descriptor.
- **Client secret only, for now.** Microsoft advises certificates or federated
  credentials for production blueprints. The owner's decision named a secret;
  a federated credential belongs with the Inflect-published blueprint (Step 7).
