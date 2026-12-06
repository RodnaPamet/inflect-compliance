# 2026-12-06 — Hybrid signatures on scanner and prober reports (post-quantum step 4)

**Issue:** #6089 (step 4 of #6085). Contract: `@rodnapamet/scanent-contract` 0.20.0.

## Design

scanent 0.20.0 can sign every report kind with Ed25519 AND ML-DSA-65 over the
same message, under a hybrid id per kind (harness `/5`, integrations `/2`,
agent-rules `/2`, probes `/3` = `/1`'s body and `/4` = `/2`'s). Its verifier
takes each trusted key as a string (the Ed25519 half alone, as before) or as
`{ ed25519, mlDsa65 }`, and decides:

```
trusted key            report signed with        result
Ed25519 only           Ed25519                   verified
Ed25519 only           both halves               UNTRUSTED_SIGNER
both halves            Ed25519                   DOWNGRADED_SIGNATURE
both halves            both, the same ML-DSA     verified
```

Inflect's side is a nullable `publicKeyMlDsa` on the two registers whose keys
verify reports, `AgentHarnessScannerKey` and `AgentProberKey`, and one change in
each of the four ingests: they pass `trustedSignerKeyOf(row)` instead of the
bare `publicKey`. The approver register is unchanged: Inflect never verifies a
scope, it only matches the approver's fingerprint.

A key gets its half at registration (optional field) or later, once, through
`PATCH …/harness-scanner-keys/:keyId` / `…/prober-keys/:keyId` under
`admin.agent_registry`. The register cards show each key's suite and offer
"Add ML-DSA-65 half" on a live Ed25519 key; the dialog says it cannot be undone
and that the key file must already hold the ML-DSA-65 key.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261206140000_signer_key_ml_dsa_half/` | Column, shape CHECK, one-way trigger; `ProbeRun` contract and receiver CHECKs widened to `/3` and `/4` |
| `src/lib/agentic/signer-key-halves.ts` | Normalise the half, build the trusted key, map the trigger's refusals |
| `src/app-layer/usecases/agent-harness-scanner-keys.ts`, `agent-prober-keys.ts` | Optional half at registration; `add…MlDsaHalf`; lists carry `mlDsa` |
| `src/app-layer/usecases/agent-harness-scans.ts`, `third-party-app-scans.ts`, `agent-rule-scans.ts`, `probe-runs.ts` | Pass both halves; the probe ingest names its four ids and reads `/4`'s receiver |
| `src/app/api/t/[tenantSlug]/admin/agents/{harness-scanner-keys,prober-keys}/[keyId]/route.ts` | `PATCH` to add the half |
| `src/app/t/[tenantSlug]/(app)/agents/reports/keys/MlDsaHalf.tsx` | Suite badge, optional register field, add-half dialog |
| `deploy/harness-scanner/remote.sh`, `vm.sh`, `.github/workflows/scanner-vm.yml` | `add-ml-dsa`: Inflect's own scanner key gains its half, once |
| `deploy/docker-compose.harness-scanner.yml`, `package.json` | scanent 0.20.0: the image digest and the contract package; Node floor 24.7 |

## Decisions

- **The half is set once and never removed (owner decision 2).** Removing or
  replacing it would let an Ed25519-only report verify again, which is the
  downgrade the hybrid exists to stop. The usecase refuses it, and the trigger
  refuses it for every writer, a raw `UPDATE` included. A revoked key is not
  given a half: it verifies nothing, so the row would only claim a strength it
  never had.
- **The Ed25519 half stays the identity.** `keyFingerprint` is not recomputed,
  so the unique index, the prober/approver disjointness trigger, every scan's
  `scannerKeyId` and every engagement scope's signer fingerprint are untouched.
- **No suite column on the scans.** A stored `signature` is 128 hex characters
  (Ed25519) or 6,746 (hybrid). Both lengths are fixed, so the suite is
  recoverable from the stored row; a probe run also stores its id.
- **The probe ingest names its ids.** `ACCEPTED_PROBE_CONTRACTS` was the
  package's whole list, so a package release added ids the database CHECK
  refused at insert. It is now the four ids, matching the CHECK.
- **The parse proves the shape, not the owner.** Any 1,952 bytes decode as an
  ML-DSA-65 public key, so a wrong half is accepted at save. A wrong half is
  caught by the first report, which is refused, so the dialog says to add the
  half the key file already holds.
- **Order of operations matters, and the UI says so.** Adding the half before
  the scanner signs with both halves refuses its Ed25519 reports until it does.
  Giving the scanner its ML-DSA key first means its hybrid reports are
  `UNTRUSTED_SIGNER` until the half is registered. Either way, about one scan
  is lost if the two steps are far apart. `scanent keygen` still defaults to
  Ed25519, so nothing changes until both are done on purpose.
- **Node 24.7 is the floor.** ML-DSA-65 comes from Node's own `crypto`, which
  has it from 24.7; the image (24.23) and CI were already above it, and
  `engines` now says so.
- **Inflect's own scanner gets its half by an action, not by `configure`.**
  `configure` keeps the key it made; `add-ml-dsa` appends an ML-DSA-65 block to
  the same variable, once, and restarts nothing, so the owner registers the
  half and then runs `start`. A scanent older than 0.20.0 cannot read that key,
  so the overlay's rollback note stops at 0.20.0 once the action has run.
- **The migration sorts after main's.** It was written as `20261206100000`;
  two A2A migrations stamped 12:00 and 13:00 merged first, so it is
  `20261206140000` and applies in order rather than out of it.
