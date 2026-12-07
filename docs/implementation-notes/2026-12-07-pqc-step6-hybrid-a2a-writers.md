# 2026-12-07 — Post-quantum step 6: hybrid A2A writers (#6091)

## Design

Step 5 (#6090) taught every A2A verifier the hybrid Ed25519 + ML-DSA-65 suite,
taking the required suite from the trusted KEY. Step 6 is the writer half: each
workspace's key gains its ML-DSA-65 half, and everything it signs is hybrid.

```
resolveTenantA2aSigningKey
  ├─ key in force has a half → rebuild it from the encrypted seed
  └─ no half yet             → mint, conditional updateMany claim
                               (retiredAt NULL AND publicKeyMlDsa NULL),
                               winner audits TENANT_A2A_SIGNING_KEY_ML_DSA_HALF_ADDED,
                               loser re-reads the winner's half
        │
        ├─ receiptSigningFor(key)               → v2 (compact header) / v1
        ├─ peerInvitationAcceptVersionFor(key)  → v2 / v1
        └─ stableCardSigner(ctx, key)           → card signer whose ML-DSA
                                                  half reads TenantA2aCardSignature
```

The version a key signs and the version a verifier requires both come from the
key, so a key with no half signs exactly as before, byte for byte.

**Card stability.** Node's ML-DSA-65 signing is hedged, with no deterministic
option in Node 24.22 / OpenSSL 3.5.9. A peer's pin (`hashAgentCard`) covers the
whole card, signatures included, and is re-read within 15 minutes, so a card
signed fresh on each fetch would break every pin. Each ML-DSA signature of a
card is therefore stored once in `TenantA2aCardSignature`, keyed by
`(tenantId, keyId, sha256(exact bytes signed))`, and reused. Racing replicas
insert with `skipDuplicates` and re-read, so they converge on the first row.
A stored signature is verified before use, and one that fails refuses the card:
re-signing it would change the card silently.

The card signers in `own-card.ts` became async and take an `A2aCardSigner` whose
ML-DSA half is a callback, so the module stays pure. Ed25519 is still signed by
Node directly (deterministic).

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261207100000_a2a_card_signature/` | The store: shape CHECK, write-once trigger, RLS, `app_user` SELECT + INSERT only |
| `src/app-layer/usecases/a2a-signing-key.ts` | Half on first use, rotation of both halves, `stableCardSigner`; the store's only writer |
| `src/lib/agentic/a2a/own-card.ts` | Hybrid card signature and ML-DSA-65 JWS (`AKP` jwk); async signers; half must equal the card's entry |
| `src/lib/agentic/a2a/receipt.ts` | `receiptSigningFor` |
| `src/lib/agentic/a2a/invitation.ts` | Version-2 acceptance from a hybrid key; refuses a body whose `v` is not the key's |
| `src/lib/agentic/a2a/signer-key.ts` | `a2aSigningSuiteOf` |
| `a2a-outbound.ts`, `a2a-inbound.ts`, `a2a-agent-card.ts`, `peer-invitations.ts`, `a2a-peer-credentials.ts` | Sign with the key's version; outbound rows store the signer's half; the handoff carries it |
| `SigningKeyPanel.tsx`, `PeerDetailClient.tsx` | Show the suite and the half |

## Decisions

- **D8, store the card's signatures** (owner, 2026-12-07), over adding a
  deterministic ML-DSA library: the plan's rule is no new cryptography library
  where Node has it.
- **The half is added on first use, not by a backfill.** A tenant that never
  uses A2A never decrypts its seed, and the step-5 trigger already admits
  exactly one NULL→value set on a key in force.
- **Publishing the half changes the card once.** Every peer that pinned it
  re-approves it once, and its approval records the half; from then on it
  refuses Ed25519 alone from us. For the A2A pilot both workspaces are ours.
- **Rollback is forward-fix for A2A.** A half is one-way, so a reverted build
  would sign Ed25519-only with a key peers know as hybrid, and they would refuse
  it. The migration is additive.
- **Receipts and acceptances are signed fresh.** Their exact bytes are stored or
  used once, so hedging costs nothing there.
