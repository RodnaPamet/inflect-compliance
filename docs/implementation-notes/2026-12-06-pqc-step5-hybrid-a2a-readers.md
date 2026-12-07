# 2026-12-06 — Post-quantum step 5: hybrid A2A readers (#6090)

**Commit:** see the pull request for #6090.

## Design

Deploy 1 of 2 for hybrid A2A signatures (Ed25519 + ML-DSA-65). Every verifier
learns the hybrid suite and the storage gains room for the ML-DSA halves.
Nothing is signed hybrid: `rotateTenantA2aSigningKey` still mints Ed25519 only,
and the card, receipt and acceptance signers are unchanged. Step 6 (#6091) adds
the writers once this deploy is in production.

```
trusted key  ──► a2aVerificationKeys(key) ──► { suite, keys }
  (Ed25519,        suite = ed25519            │
   ML-DSA half?)   or ed25519+ml-dsa-65       ▼
                                   receipt / card / JWS / acceptance
                                   must offer exactly that suite
                                   (otherwise refused), then verifyWithSuite
```

- **The suite is the key's.** A key holding an ML-DSA half requires the hybrid
  and refuses Ed25519 alone (`RECEIPT_DOWNGRADED`); a key without one refuses a
  hybrid (`RECEIPT_SUITE_UNEXPECTED`). A half that does not parse refuses; it
  never falls back to Ed25519.
- **Receipt version 2** is version 1 with `v` changed. It travels in the compact
  header (owner decision D7): `2.` + base64url(canonical statement) + `.` +
  base64url(signature bytes), capped at 8 KB. Version 1 keeps base64url JSON and
  its 4 KB cap; a header's form must agree with its statement's `v`.
- **Stored receipts** answer to their own row's half
  (`PeerAgentMessage.signerPublicKeyMlDsa`). A row with none is checked as
  Ed25519 even if its key later gained a half; a row with one answers only to a
  held key with the same half. Nothing old is relabelled, and the peer page
  shows each row's suite.
- **Cards** may carry `publicKeyMlDsa` on a `signingKeys[]` entry. A hybrid
  CURRENT key needs `x-inflect-signature.alg` = `Ed25519+ML-DSA-65` and, in the
  JWS, an EdDSA entry and an ML-DSA-65 entry with the same `kid`.
- **Peers gain their half once**, from a card a person approves (same Ed25519
  fingerprint); a card that withdraws or changes a held half refuses the
  approval (409). A pasted registration may carry the half beside its key.
- **Acceptance version 2** (`inflect-a2a-invitation-accept/2`) carries the
  hybrid signature as base64url in the signature header.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261206160000_a2a_ml_dsa_half/` | Four nullable columns, shape CHECKs, the one-way triggers, the extended tenant-key trigger (half set once, seed re-wrap admitted, seed cleared at retirement) |
| `src/lib/agentic/a2a/signer-key.ts` | `a2aVerificationKeys`: the one place the required suite is decided |
| `src/lib/agentic/a2a/receipt.ts` | Version 2, the compact header, suite-aware header and stored verification |
| `src/lib/agentic/a2a/own-card.ts` | Hybrid card and JWS verification; `cardSigningKey` returns both halves |
| `src/lib/agentic/a2a/invitation.ts` | Acceptance version 2 |
| `src/lib/agentic/a2a/signing-key.ts` | `a2aMlDsaKeyFromSeed` (for step 6 and the tests) |
| `src/app-layer/usecases/peer-agents.ts` | Half from card or paste at registration; gained once at approval |
| `src/app-layer/usecases/a2a-*.ts`, `peer-invitations.ts`, `services/agent-control-tests.ts` | Pass both halves to every verifier; store the row's half |
| `src/lib/security/encrypted-fields.ts` | `privateKeySeedMlDsa` in the Epic B manifest |
| Peer pages, `messages/{en,bg}.json` | Suite shown per peer key and per receipt; optional half on the paste form |

## Decisions

- **Compact header, not the body (D7).** A hybrid signature is 6,746 hex
  characters; the body would have changed what the digest covers on every
  surface. The compact form fits in 8 KB without that.
- **The ML-DSA private key is stored as its 32-byte seed**, as the Ed25519 one
  is: Node exports a seed-shaped PKCS#8, so one encrypted column and a fixed
  prefix rebuild it, and the DEK sweep's re-wrap rule applies unchanged.
- **The tenant-key trigger admits the new seed's re-wrap.** Without it the DEK
  and KEK rotation sweeps would fail on any key holding a half.
- **Readers before writers.** Shipping a verifier that refuses Ed25519 from a
  hybrid key now means no pinned peer can be downgraded once step 6 signs
  hybrid. Step 6's card change alters the card hash, so every pinned peer
  re-approves that workspace's card once; its pull request says so.
