# 2026-12-17 — Agent 365 Step 4b: Microsoft-side agents through scanent

**Commit:** `Agent 365 Step 4b: read in Microsoft-side agents through scanent 0.29.0`

## Design

The scanner's half shipped as scanent 0.29.0 (scanent #128, #139, #140). It
adds two source kinds: `agent365`, the agents a Microsoft 365 tenant's
Agent 365 catalogue lists (Copilot packages, Graph v1.0), and
`entra-agent-id`, the Entra agent identities a directory holds (Graph beta). A
report that carries either kind is written under `inflect-agent-harness/6`
(`/4` plus the two kinds, Ed25519) or `/7` (`/6` signed hybrid). Otherwise the
scanner keeps writing `/4` or `/5`.

Inflect's half is the usual contract bump plus one migration:

```
scanent 0.29.0 report ──► verifyAndParseHarnessReport (package: /2–/7 accepted)
                     └──► planHarnessScan (package: LISTED_AS_AN_AGENT sign,
                                           both kinds not identity-bearing)
                     └──► registerClaimsFor (4a): entra:sp:<objectId> links an
                          identity Inflect created to its register row
```

## Files

| File | Role |
|---|---|
| `package.json`, `package-lock.json` | `@rodnapamet/scanent-contract` 0.28.0 → 0.29.0 (release file, sha512 by hand, checksum checked); `license:check` names the new version |
| `prisma/migrations/20261217160000_agent_harness_estate_agent365_sources/` | Widens `AgentHarnessEstateSource_kind_known` to the eleven kinds |
| `messages/en.json`, `messages/bg.json` | Estate form labels for the two kinds |
| `tests/helpers/agent-harness-fake-scanner.ts` | `validV6ReportBody`: the reference `/6` body, with the two agent shapes scanent reports |
| `docs/agent-harness-contract.md`, `CLAUDE.md` | The ids in force and what the two kinds mean |

## Decisions

- **No ingest code changed.** The accepted ids, the strict schemas, the model
  signs and the identity-bearing table all come from the package, so the bump
  carries them. What Inflect owns is the estate CHECK (a test holds it to
  `SOURCE_KINDS`) and the form labels.
- **A listed identity merges with Inflect's own.** scanent reports an Entra
  agent identity, and a package naming one, under `entra:sp:<objectId>`. That
  is the form 4a's `registerClaimsFor` keys on, so an identity Inflect created
  links its principal on the next complete scan with no new code. A package
  with no identity is `m365:package:<id>` and stays a shadow agent until a
  person registers it through the intake.
- **`LISTED_AS_AN_AGENT` changes a planned finding.** An unregistered principal
  the directory lists as an agent plans `SHADOW_AGENT`, not
  `UNREGISTERED_IDENTITY`. A principal found only through `entra-sp` is
  unchanged, and a test holds both sides.
- **Neither kind is identity-bearing.** They report no credential, so an
  incomplete `agent365` read (a tenant without the licence) does not stop an
  `ORPHAN_CREDENTIAL` from opening.
- **Not proven live.** Both sources were tested only against a fake Graph in
  scanent and against the reference body here. The first live scan against a
  tenant with Agent 365 is an owner step (checklist C).
