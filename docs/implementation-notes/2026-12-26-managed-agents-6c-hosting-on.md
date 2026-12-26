# 2026-12-26 — Hosted Managed Agents switched on (Step 6c, MA-C1)

## Design

Step 6c of `docs/claude-managed-agents-design.md` is the sub-processor
activation of Anthropic (g): `HOSTED_MANAGED_AGENTS_ACTIVE` goes from `false`
to `true`. The hosted path itself is Step 6b's (#5933) and does not change.

A workspace's data reaches Inflect's own Anthropic organisation only when every
term of `resolveManagedAgentsWorkspace` holds, in this order: the constant, the
deployment's hosted workspace pair, the Owner's opt-in (in person), a residency
that is not `LOCAL_ONLY`, and the plan entitlement. A workspace that connected
its own Anthropic workspace runs there instead.

## Files

| File | Role |
| --- | --- |
| `src/lib/billing/entitlements.ts` | ENTERPRISE includes `hostedManagedAgents` (its own commit) |
| `src/lib/agentic/managed-agents/hosted-activation.ts` | the constant, `true` (its own commit) |
| `tests/guards/hosted-managed-agents-activation.test.ts` | pins the shipped value |
| `docs/sub-processors.md` | Anthropic (g) in effect; policy step 4 done |

## Decisions

- **The entitlement is ENTERPRISE only** (owner decision, 2026-12-26). Production
  has no `STRIPE_SECRET_KEY`, so every workspace there resolves to ENTERPRISE;
  the bars that remain are the Owner's opt-in and the hosted key.
- **No compose change.** `app` and `worker` take `/opt/inflect/.env.prod`
  through `env_file:`, so the two hosted variables arrive with no repo change.
  Watchtower replaces images, not configuration, so the containers must be
  recreated (`deploy/apply.sh`, or `VM apply`) after the variables are added.
- **The guard pins the value.** It accepted either literal before; now it
  asserts `true`, so the rollback commit flips both together and nobody can
  flip the constant without the test saying so.
- **The rollback leaves no stranded data.** Back to `false`, every hosted run
  refuses `HOSTED_NOT_ACTIVE`, the opt-in writer refuses `HOSTED_NOT_OFFERED`,
  and hosted clean-up records stay `OPEN` until they end `ABANDONED` after 30
  days. Sessions are deleted at each run's settle regardless, so only archived
  agents (no tenant text) and any session whose delete failed remain; switching
  back on lets the reconciliation finish those by recorded id.
