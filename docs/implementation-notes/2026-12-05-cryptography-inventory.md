# 2026-12-05 — The cryptography inventory and its check (#6087, post-quantum step 2)

**Commit:** see the pull request "Part of #6085: the cryptography inventory (step 2, #6087)".

## Design

```
src/, scripts/ (git-listed, tests excluded) ─┐
scanent-contract dist/*.js (calls only)      ├─► findPublicKeyUses (TS syntax tree)
                                             │        │
                                             │        ▼
            CLASSIFIED_SITES { file → row } ◄─┴── every detected file listed, every listed file still detected
                       │
                       ▼
   docs/cryptography-inventory.md  ── every named row (PK-.., SY-..) is a row of its tables
```

- `docs/cryptography-inventory.md` (authoritative): sixteen public-key rows and
  one symmetric row the check sees, each with purpose, algorithm, where, who
  chooses, whether a quantum computer breaks it, and the step of #6085 that
  covers it or why none does; then the symmetric and hash uses that need no
  change.
- `tests/helpers/public-key-uses.ts`: the detector.
- `tests/guardrails/cryptography-inventory.test.ts`: the registry and the three
  checks, plus a non-empty population check.
- `tests/unit/public-key-uses-detector.test.ts`: what the detector must and must
  not see.

## Decisions

- **A guard over the syntax tree, not an ESLint rule.** The rule is a
  cross-file registry (every detected file in a list, every list entry in a
  document), which `eslint-rules/README.md` puts in `tests/`. The detection is
  still syntactic (`ts.createSourceFile`), so comments are not uses and an
  aliased import is.
- **The scanent package is scanned, calls only.** `src/` re-exports its
  signature checks, so a verifier a scanent release adds would otherwise go
  unseen. Its schemas name `ed25519` in every contract, so literals there are
  not counted; the two modules that actually call `crypto.verify` are.
- **Hashes and symmetric cryptography are not uses.** `createHash`,
  `createHmac`, ciphers, HKDF and `subtle.digest` need no change under the
  design's rules, and counting them would bury the list.
- **Algorithm literals count in Inflect's own files.** A JWT allowlist or a
  JWK curve is where an algorithm is chosen even when no `crypto` call is in
  the same file (`oidc-client.ts`, `web-bot-auth/directory.ts`).
- **One row per purpose, files point at rows.** Four Web Bot Auth files share
  PK-10; the inventory stays readable and the registry stays exact.
- **Shell and configuration are listed by hand.** The deploy scripts and the
  TLS rows are not TypeScript; the inventory says which rows the check does not
  read.
- **The dead `jsonwebtoken` import in `src/lib/auth.ts` was removed** rather
  than classified: it was imported and never used, and a row for a use that
  does not exist would be a false entry.
