# 2026-12-13 — CRM hardening review (Inflect Business P03.H)

**Commit:** see the pull request that adds this note.

## Design

P03.H asks for an independent check of P03.1 to P03.3 against the
pre-change baseline, and an attempt to disprove the release gate ("a merge
revives consent"). Most of what it names already has a test beside the code
that built it. This step adds the one piece nobody had written down end to
end: CRM running with ERP, GRC and Audit off, and the disabled side holding
on every surface.

`tests/integration/crm-runs-alone.test.ts` builds three workspaces on the
real database:

```
ORG_X (EXPLICIT, CRM granted) ── ALONE      CRM and the Platform, nothing else
                              └─ SWITCHED   opts out of CRM part way, then back in
ORG_L (LEGACY, nothing granted) ─ LEGACY    flagged for CRM, never granted
```

and asks the real gates:

| Surface | ALONE | LEGACY / SWITCHED while off |
| --- | --- | --- |
| API gate, every tenant route on disk | CRM and Platform admitted, GRC, Audit and ERP refused | every CRM route refused, 404 `MODULE_NOT_GRANTED` |
| Page gates, every tenant page on disk | CRM and Platform shown, the rest refused | every CRM page sent to the dashboard |
| Route handlers through a `*` workspace key | accounts, leads, conversion, search, import stage, map, commit, rejects export all answer; controls and ERP answer 404 | every CRM route 404; the key holds no `crm.*` key |
| Usecases | the whole flow, Cyrillic included | every CRM usecase refused, a forged context claiming CRM too |
| Public intake form | a repeated enquiry yields one assigned lead | 404 while off; accepted again after the opt-in |
| Jobs and legacy search | every registered `crm-` job is one CRM declares; admission refuses the legacy, opted-out and workspace-less payloads; CRM has no global search entry | admitted only where CRM is held |

The SWITCHED workspace also checks a context built while CRM was held: after
the opt-out every usecase refuses it, because each one reads the workspace
again (`assertTenantHoldsModule`) rather than trusting `ctx.heldModules`.
After the opt-in the records are unchanged and the mapped import commits
where it stopped.

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-runs-alone.test.ts` | The checks above |

## Decisions

- **The route list is the disk, judged by the ownership map.** The test walks
  `routePopulation()` and resolves each route's owner from
  `docs/inflect-business/ownership-map.json`, so a CRM route added later is
  checked without anyone editing this test. The baseline unit test already
  decides the same profile from the pure functions; this one asks the
  database-backed gate.
- **Routes are reached with an API key.** A `*` key resolves to ADMIN's
  permissions before the module mask, which makes it the widest credential a
  workspace can issue, and it reaches a route handler without a session.
- **Mutation-checked.** Turning off the explicit-mode branch of the API gate
  fails three of the tests; letting `assertTenantHoldsModule` trust a
  context's `heldModules` fails the forged and stale-context tests.
- **Verdict BLOCKED on production proof only.** Every local check passes. The
  CRM flag is unset in production, so no production workspace holds CRM, and
  the proof by direct URL and API key there waits for an internal workspace
  to be flagged (U19). The rest of P03.H is covered by the suites beside the
  code: `crm-intake` (replayed form, forged fields, withdrawn consent,
  Cyrillic, shared mailbox), `crm-records` (simultaneous conversions, one
  customer link and one event, two workspaces with one company number,
  private records), `crm-search`, and `crm-import` (the ten-row gate, the
  same person twice with one opt-out and an older positive record through
  merge, split and replay, formulas in the rejects export, reversal and
  pause).
