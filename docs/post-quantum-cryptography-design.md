# Post-quantum cryptography in Inflect

> **Status: living design** — what a large quantum computer would break in
> Inflect, what it would not, and the plan to move the parts it would break. The
> **Current state** section is true today. The **Roadmap** section is the plan,
> one pull request per step, each a sub-issue of tracking issue #6085. If the
> code contradicts a fact here, the code wins and the pull request that finds it
> corrects this document.

## Why

A large enough quantum computer breaks the public-key cryptography in use
everywhere: RSA, and elliptic-curve schemes such as ECDSA, X25519 and Ed25519. A
signature under such a key can then be forged, and a recorded key exchange can
be decrypted. Symmetric encryption and hashes are not broken: the best known
quantum attack roughly halves their strength, so AES-256 and SHA-256 keep a wide
margin.

No such computer exists. What changed in 2026 is that published estimates of the
hardware it needs kept falling, the NSA told national-security systems to move
now, and NIST's transition plan (IR 8547) deprecates the vulnerable public-key
algorithms after 2030 and disallows them after 2035.

## Current state (true today)

Every signature Inflect makes with a key of its own goes through one module,
`src/lib/security/signature-suite.ts` (#6088). It signs and verifies under a suite
the caller names: `ed25519`, `ml-dsa-65` (Node's own, checked against NIST's
published vectors), or the hybrid `ed25519+ml-dsa-65`, which verifies only when
both signatures do. The verifier names the suite it requires and a signature is
accepted only at that suite's exact length, so a lone Ed25519 signature never
passes a hybrid check.

A2A is signed hybrid since step 6 (#6091). Each workspace's A2A key holds an
ML-DSA-65 half beside its Ed25519 one: a rotation mints both, and a key minted
before step 6 gains its half on first use, once. A key holding its half signs
its card (`Ed25519+ML-DSA-65`, and an ML-DSA-65 JWS entry beside the EdDSA one),
its receipts (version 2, compact header, D7) and its invitation acceptances
(version 2). The card's ML-DSA signatures are stored and reused, so the card is
the same bytes on every fetch (D8). Every verifier requires the suite of the key
it trusts (step 5), so a peer that has recorded a workspace's half refuses an
Ed25519-only signature from it. Publishing the half changes the card once, and
every peer that pinned it re-approves it once.

Web Bot Auth request signatures still sign with `ed25519` alone (D4), and so do
the evidence seals until step 7.

Scanner and prober reports, which scanent signs and Inflect verifies, may be
hybrid since step 4 (#6089). scanent 0.20.0 signs every report kind with both
Ed25519 and ML-DSA-65 under its own contract id when the scanner's key file
holds both keys. A key in the scanner or prober register may then be given its
ML-DSA-65 half (`publicKeyMlDsa`), once and never removed. With both halves the
key accepts only reports signed with both, and refuses one signed with the
Ed25519 half alone (`DOWNGRADED_SIGNATURE`).

`docs/cryptography-inventory.md` is the complete list of public-key uses, one
row each with the step that covers it. `tests/guardrails/cryptography-inventory.test.ts`
fails a pull request that adds a public-key use without a row there (#6087). The
sections below explain the exposure; the inventory is the list.

### What is already safe

Everything Inflect encrypts or seals with a key it holds itself is symmetric:

- **Stored data.** Field encryption is AES-256-GCM (`src/lib/security/encryption.ts`).
  Each workspace's data key is wrapped by the master key with AES-256-GCM too
  (`tenant-keys.ts`), so no RSA or elliptic curve sits anywhere in the at-rest
  key chain. A stolen database dump is no easier to read with a quantum computer.
- **Key derivation and keyed digests.** HKDF-SHA256 and HMAC-SHA256: `deriveSubkey`,
  the lookup hashes (`hashForLookup`), `keyedChangeDigest`, the MCP exchanged
  token (`ifxt_`), the assistant answer seal, the sampling seeds, the SSO flow
  cookie, outbound and inbound webhook signatures.
- **The session.** NextAuth's cookie is a JWE with `dir` + `A256GCM`. The A2A
  host-consumer token is HS256.
- **Passwords and tokens at rest.** bcrypt (cost 12) over SHA-256 for passwords;
  SHA-256 for every bearer token stored hashed.
- **Integrity.** The audit log's hash chain, evidence and export digests are
  SHA-256.
- **MFA.** TOTP is HMAC-SHA1 (RFC 6238, what authenticator apps speak), and its
  secret is AES-256-GCM at rest.

### Exposure 1: connections recorded now, decrypted later

Somebody who records encrypted traffic today can decrypt it once a quantum
computer exists. This is the one exposure that is already live.

- **Browsers to Inflect.** Caddy terminates TLS (`deploy/caddy/Caddyfile`, no
  `tls` block), so the key exchange is Caddy's default. Caddy 2.10.0 is the first
  release whose default list (`defaultCurves` in its `modules/caddytls/values.go`)
  puts the hybrid group `X25519MLKEM768` first. The image is pinned to
  `caddy:2.11-alpine` (#6086).
- **Inflect's outbound calls.** Webhooks, identity providers, integrations, the
  in-deployment AI service and LDAPS use Node's defaults: no cipher, curve or
  `ecdhCurve` is set in code. Node 24.5.0 moved its bundled OpenSSL to 3.5, whose
  default groups include `X25519MLKEM768`, and 24.7.0 added ML-KEM and ML-DSA to
  `node:crypto`. The image is pinned to `node:24.23-alpine` (#6086). The other
  side decides whether the hybrid group is used.
- **What holds this.** `tests/guardrails/tls-key-exchange-image-floors.test.ts`
  fails CI when a `caddy` or `node` image reference names no minor version, or one
  below 2.10 or 24.7. The workflow `.github/workflows/tls-key-exchange.yml` offers
  the edge `X25519MLKEM768` and no other group, weekly, and opens an issue when
  the handshake fails. This repository's sandbox cannot make that check itself,
  because its proxy terminates TLS.
- **Observed.** The first run, on 2026-12-04, completed a TLS 1.3 handshake with
  the production edge offering `X25519MLKEM768` alone, and OpenSSL reported that
  group as negotiated (#6086).
- **Inside the VM.** The app, worker, Postgres and Redis talk over the Docker
  network of one host. Nothing crosses the internet.

### Exposure 2: signatures on records meant to last

A forged signature becomes possible only once a quantum computer exists, so
nothing is lost today. But a record signed in 2026 then proves nothing, and
compliance evidence is kept for years. These are Inflect's own signatures, all
Ed25519:

| Signed thing | Where | Algorithm named in the format? |
| --- | --- | --- |
| A2A receipt (`x-inflect-a2a-receipt`) | `src/lib/agentic/a2a/receipt.ts` | No. Version `inflect-a2a-receipt/1`; signature fixed at 128 hex characters; header capped at 4096 bytes (`A2A_RECEIPT_HEADER_MAX_BYTES`) |
| A2A agent card | `src/lib/agentic/a2a/own-card.ts` | Yes, `x-inflect-signature.alg`, accepted only as `Ed25519` |
| A2A invitation acceptance | `src/lib/agentic/a2a/invitation.ts` | No. 128 hex characters |
| Scanner and prober reports | `@rodnapamet/scanent-contract` (`verifySignedEnvelope`) | Yes, `signature.alg`: `ed25519`, or `ed25519+ml-dsa-65` under the hybrid contract ids (step 4) |
| Web Bot Auth request signatures | `src/lib/web-bot-auth/` | Yes, RFC 9421 `alg="ed25519"`, as the IETF draft defines |

Scanner and agent-action receipts are verified here but signed elsewhere: by
scanent's scanner, and by the outside receipt signer whose public key is
`PIPELOCK_PUBLIC_KEY`.

### Signatures chosen by other parties

Inflect only verifies these, and can move only after the signer does:

- **OIDC ID tokens:** RS*, PS*, ES* or EdDSA, per the allowlist
  `ID_TOKEN_SIGNING_ALGORITHMS` (`src/lib/security/oidc-client.ts`).
- **SAML assertions:** RSA only, `rsa-sha256` and `rsa-sha512`
  (`src/lib/security/saml-client.ts`).
- **Google's service-account grant:** Inflect signs a JWT with RS256 because
  Google requires it (`providers/google-workspace/index.ts`).
- **Internal mTLS:** the OpenShell gateway's certificates are ECDSA P-256
  (`deploy/openshell/regenerate-pki.sh`). They authenticate only; the key
  exchange is Node's.

### Sizes, which shape the design

| Algorithm | Public key | Signature |
| --- | --- | --- |
| Ed25519 | 32 B | 64 B |
| ML-DSA-44 | 1,312 B | 2,420 B |
| ML-DSA-65 | 1,952 B | 3,309 B |
| ML-DSA-87 | 2,592 B | 4,627 B |
| SLH-DSA-SHA2-128s | 32 B | 7,856 B |

A hybrid signature is the Ed25519 signature plus the ML-DSA one. An ML-DSA-65
signature alone, hex-encoded, is 6,618 characters: it does not fit the A2A
receipt header, and it does not fit HTTP headers in general.

## Decisions for the owner

Each has a recommended answer. A step that depends on one waits for it.

1. **Hybrid or post-quantum only (D1).** Recommended: **hybrid**, Ed25519 and
   ML-DSA-65 over the same message, both required to verify. It stays safe if
   either algorithm falls, and ML-DSA is young.
2. **ML-DSA parameter set (D2).** Recommended: **ML-DSA-65** (NIST category 3).
   ML-DSA-44 is smaller and category 2; ML-DSA-87 is larger and category 5.
3. **Archive seals on evidence (D3).** Recommended: **ML-DSA-65 alone** for the
   seal (Step 7). SLH-DSA rests only on hash functions, which makes it the most
   conservative choice, but its signatures are 8 to 50 KB. It can be added to the
   seal later without changing what is sealed.
4. **Web Bot Auth (D4).** Recommended: **stay on Ed25519** until the IETF draft
   and the verifiers define a post-quantum algorithm. A signature they cannot
   check helps nobody.
5. **Internal OpenShell certificates (D5).** Recommended: **leave them** until the
   PKI is next regenerated. They authenticate only, and their key exchange
   becomes hybrid with Step 1.
6. **A customer-facing feature (D6).** Customers face the same 2030 and 2035
   dates. A post-quantum readiness library, like the ISA 315 library, is a
   product decision and is not part of this plan.
7. **Where a version-2 A2A receipt travels (D7).** Decided by the owner on
   2026-12-06: in the **compact header**, not the body. The value is `2.`, the
   base64url of the canonical statement, `.`, and the base64url of the hybrid
   signature, about 5.2 KB, capped at 8 KB. Version 1 keeps its 4 KB cap.
8. **How the card stays byte-stable (D8).** Decided by the owner on
   2026-12-07: **store the card's ML-DSA signatures**. Node's ML-DSA-65 signing
   is hedged, so the same card signed twice gives different bytes, and a peer's
   pin covers the whole card. Each ML-DSA signature of a card is stored once
   (`TenantA2aCardSignature`, write-once, keyed by the SHA-256 of the exact
   bytes signed) and reused. This keeps Node's own `crypto`, as the rules below
   require.

## Rules every step obeys

- **Symmetric cryptography does not change.** No step touches AES-256-GCM,
  HKDF, HMAC or the hashes. They are already safe, and changing them would
  re-encrypt data for nothing.
- **A verifier is told which algorithms it requires.** It never takes them from
  the signed thing alone. A hybrid key never accepts an Ed25519-only signature
  (no downgrade).
- **Readers before writers.** A format that gains an algorithm ships its
  verifiers in one deploy and its signers in the next, as the A2A and enum
  changes do elsewhere.
- **No new cryptography library where Node has it.** ML-DSA and ML-KEM come from
  Node's own `crypto` (24.7 and later).
- **Nothing old is relabelled.** A record signed with Ed25519 alone reads as
  that; it is never shown as post-quantum.

## Roadmap (future direction)

One pull request per step, in this order. Each is a sub-issue of #6085.

| Step | Issue | What |
| --- | --- | --- |
| 1 | #6086 | Pin the Caddy and Node images at versions with the hybrid key exchange by default, a ratchet on the pins, and a check that production negotiates `X25519MLKEM768` |
| 2 | #6087 | `docs/cryptography-inventory.md`, and a ratchet that fails CI on an unclassified public-key use (shipped) |
| 3 | #6088 | One signature module (`src/lib/security/signature-suite.ts`) with Ed25519, ML-DSA-65 and the hybrid suite; the A2A code moves onto it unchanged (shipped) |
| 4 | #6089 | Hybrid signatures on scanner and prober reports: a scanent release, and both key halves in the registers (shipped) |
| 5 | #6090 | Hybrid A2A, deploy 1: room for the ML-DSA halves, and every verifier (receipt version 2 in the compact header, D7; the hybrid card and JWS; acceptance version 2); nothing is signed hybrid yet (shipped) |
| 6 | #6091 | Hybrid A2A, deploy 2: workspaces sign hybrid (the key's half added on first use; card signatures stored, D8), and refuse Ed25519-only from a hybrid peer (shipped) |
| 7 | #6092 | ML-DSA-65 seals on evidence artefacts, frozen packs and access-review evidence, with a verify action |
| 8 | #6093 | Accept ML-DSA sign-in tokens once the libraries do, and a quarterly review of third-party algorithms |

The plan is done when production is proven to negotiate a hybrid key exchange,
every public-key use is classified, and every signature Inflect makes on a record
meant to last is hybrid, or this document says why not.

## Sources

- NIST IR 8547, *Transition to Post-Quantum Cryptography Standards*; FIPS 203
  (ML-KEM), FIPS 204 (ML-DSA), FIPS 205 (SLH-DSA).
- Node.js 24.7.0 release notes: ML-KEM through `crypto.encapsulate` /
  `crypto.decapsulate`, ML-DSA through `crypto.sign` / `crypto.verify`.
- Cloudflare's post-quantum support table (default hybrid key agreement in Node
  24.5 and later, and in Caddy 2.10 and later).
