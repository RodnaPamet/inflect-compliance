# Cryptography inventory

Every place Inflect uses public-key cryptography, and the symmetric cryptography
and hashes it uses besides. A large enough quantum computer breaks the first kind
and not the second, so this list is what
`docs/post-quantum-cryptography-design.md` works through, one step of #6085 at a
time.

The public-key table is complete for the code CI can read: the check described
under [How the list is held](#how-the-list-is-held) fails a pull request that adds
a public-key use without a row here.

## Public-key uses

"Quantum-vulnerable" means a quantum computer could forge the signature or
recover the key exchange. "Covered by" names the step of #6085 that moves the
use, or why none does.

| Row | Purpose | Algorithm | Where | Chosen by | Quantum-vulnerable | Covered by |
| --- | --- | --- | --- | --- | --- | --- |
| PK-01 | TLS from browsers to Inflect | `X25519MLKEM768` offered first, then X25519; server certificate ECDSA or RSA from the ACME issuer | Caddy at the edge (`deploy/caddy/Caddyfile`, image pinned in `deploy/docker-compose.prod.yml`) | Shared standard (TLS 1.3); Caddy's defaults | Key exchange: no, once the client also offers the hybrid group. Certificate: yes, but it only authenticates the live connection | Step 1 (#6086), shipped |
| PK-02 | TLS from Inflect to webhooks, identity providers, integrations, the in-deployment AI service and LDAPS | Node's defaults, which offer `X25519MLKEM768` | Every outbound call; no cipher, curve or `ecdhCurve` is set in code (Node image pinned in `Dockerfile`) | The other side, among what Node offers | Only when the other side picks a classical group | Step 1 (#6086), shipped |
| PK-03 | Each workspace's A2A signing key (generated, stored encrypted, rotated). Since step 6 it holds an ML-DSA-65 half beside its Ed25519 one: a rotation mints both, and a key minted earlier gains its half on first use, once, one-way by trigger | Ed25519 + ML-DSA-65 | `src/lib/agentic/a2a/signing-key.ts`, `src/app-layer/usecases/a2a-signing-key.ts` | Us | No, once the key holds its half | Step 6 (#6091), shipped |
| PK-04 | A2A receipts (`x-inflect-a2a-receipt`), signed and verified. Since step 6 Inflect signs version 2 (hybrid, compact header) with a key holding its half, and every verifier refuses version 1 from such a key | Ed25519 + ML-DSA-65 signed; Ed25519 or the hybrid verified | `src/lib/agentic/a2a/receipt.ts` (`receiptSigningFor` picks the version), through the signature module (PK-17); the suite a key requires in `src/lib/agentic/a2a/signer-key.ts`; each stored receipt's suite reported by `listPeerMessages` and the peer page | Us | Signing: no, once the key holds its half. Verifying a peer's Ed25519-only key: yes | Steps 5 and 6 (#6090, #6091), shipped |
| PK-05 | The workspace's signed A2A agent card (Inflect's own signature and, since #6124, the spec's JWS), and the check of a peer's. Since step 6 the card names the key's ML-DSA-65 half and is signed `Ed25519+ML-DSA-65`, with an ML-DSA-65 JWS entry beside the EdDSA one. ML-DSA signing is hedged, so the card's ML-DSA signatures are stored (`TenantA2aCardSignature`) and reused, keeping the card byte-stable for the peers that pinned it | Ed25519 + ML-DSA-65 signed; Ed25519 or the hybrid verified | `src/lib/agentic/a2a/own-card.ts`, through the signature module (PK-17); the stored signatures in `src/app-layer/usecases/a2a-signing-key.ts` | Us | Signing: no, once the key holds its half | Steps 5 and 6 (#6090, #6091), shipped |
| PK-06 | A2A invitation acceptances, signed and verified. Since step 6 a key holding its half signs version 2 (hybrid); version 2 is refused from a card whose key has no half, as version 1 is from one that has | Ed25519 + ML-DSA-65 signed; Ed25519 or the hybrid verified | `src/lib/agentic/a2a/invitation.ts`, through the signature module (PK-17) | Us | Signing: no, once the key holds its half | Steps 5 and 6 (#6090, #6091), shipped |
| PK-07 | Signatures on scanner, prober, third-party application and agent-rules reports (verified), and the ML-DSA-65 half a register key may hold (`src/lib/agentic/signer-key-halves.ts`) | Ed25519, or Ed25519 + ML-DSA-65 under the hybrid contract ids | `@rodnapamet/scanent-contract`: `harness-contract` (`verifySignedEnvelope`) and `receipt-verification`, re-exported under `src/lib/agentic/` and `src/lib/mcp/` | Us (scanent) | A key held with its Ed25519 half alone: yes. A key holding both halves accepts only hybrid reports: no | Step 4 (#6089), shipped |
| PK-08 | Generating the key Inflect's own scanner signs with, and its ML-DSA-65 half | Ed25519 + ML-DSA-65; the ML-DSA-65 half added once by the `add-ml-dsa` action | `deploy/harness-scanner/remote.sh` | Us | No: since 2026-12-06 the key holds both halves, registered in Inflect, and the scanner's reports are signed with both | Step 4 (#6089), shipped and in force |
| PK-09 | Agent-action receipts from the outside receipt signer (`PIPELOCK_PUBLIC_KEY`), verified | Ed25519 | `src/app-layer/usecases/agent-action-receipt.ts`, through the package's `receipt-verification` | Third party | Yes | Step 8 (#6093): reviewed quarterly until the signer offers more |
| PK-10 | Web Bot Auth: signing Inflect's own outbound requests and publishing its key directory | Ed25519 (`alg="ed25519"`, RFC 9421) | `src/lib/web-bot-auth/` (`key.ts`, `message-signature.ts`, `sign.ts`, `directory.ts`); `scripts/web-bot-auth/validate-directory.ts` signs with published test keys, for the weekly check against Cloudflare's validator | Shared standard (IETF draft) | Yes | None: decision D4, Ed25519 stays until the draft and its verifiers define a post-quantum algorithm |
| PK-11 | Verifying OIDC ID tokens | RS256/384/512, PS256/384/512, ES256/384/512, EdDSA (`ID_TOKEN_SIGNING_ALGORITHMS`) | `src/lib/security/oidc-client.ts` (`jose`) | Third party (the identity provider) | Yes | Step 8 |
| PK-12 | Verifying SAML assertions | RSA with SHA-256 or SHA-512 | `src/lib/security/saml-client.ts` (`@node-saml/node-saml`) | Third party (the identity provider) | Yes | Step 8 |
| PK-13 | Signing the Google Workspace service-account grant | RS256 | `src/app-layer/integrations/providers/google-workspace/index.ts` | Third party (Google requires it) | Yes | Step 8 |
| PK-14 | Mutual TLS between the app and the OpenShell gateway | ECDSA P-256 certificates | `deploy/openshell/regenerate-pki.sh` | Us | Authentication only; the key exchange is Node's (PK-02) | None: decision D5, kept until the PKI is next regenerated |
| PK-15 | The SAP stub's development certificate | RSA-2048 | `deploy/sap-stub/make-dev-cert.sh` | Us | Yes | None: a local development stub, never deployed |
| PK-16 | Throwaway keys in the mobile-audit fixtures | Ed25519 | `scripts/mobile-audit/fixtures.ts` | Us | Not applicable: test data, no secret | None needed |
| PK-17 | The signature module: signs and verifies a message under a suite the caller names (`ed25519`, `ml-dsa-65`, or the hybrid `ed25519+ml-dsa-65`, which needs both) | Ed25519, ML-DSA-65 | `src/lib/security/signature-suite.ts` | Us | Ed25519 alone: yes. ML-DSA-65 and the hybrid: no | Step 3 (#6088), shipped. A2A verifies with the suite the key requires since step 5, and signs with the hybrid suite since step 6 |
| PK-18 | Verifying the Bot Framework Connector's token on a Teams or Outlook message to an Agent 365 agent (Step 6b) | RS256 | `src/app-layer/integrations/providers/microsoft-agent-365/bot-framework-token.ts` (`jose`) | Third party (Microsoft) | Yes | Step 8 |
| PK-19 | Web Bot Auth, inbound: verifying the signature a visiting agent puts on a trust-center request. The answer is a label on the visit and never authorization, so a forged one buys a wrong label and nothing else | Ed25519 (`alg="ed25519"`, RFC 9421); any other algorithm is `unverified` | `src/lib/web-bot-auth/verify.ts`, `src/lib/web-bot-auth/directory-reader.ts` | Shared standard (IETF draft) | Yes | None: decision D4, as PK-10 |
| PK-20 | Passkeys: verifying the signature a person's device gives when a passkey is made or answers the sign-in challenge. The device holds the private key; Inflect stores the public half (`UserPasskey.publicKey`) and signs nothing | Whichever the device picks of those offered: ML-DSA-44 first where the runtime supports it (Node 24), then ES384, Ed25519, ES256, RS256 | `src/app-layer/usecases/passkeys.ts` (`@simplewebauthn/server`) | Shared standard (W3C WebAuthn) | Yes, unless the device picked ML-DSA-44 | None needed here: ML-DSA-44 is already asked for first, so it is used once devices offer it. The exposure is a forged sign-in, not recorded data |

## Symmetric uses the check also lists

These rows name a token library or algorithm the check sees, but the
cryptography is symmetric, so a quantum computer does not break it.

| Row | Purpose | Algorithm | Where | Chosen by | Quantum-vulnerable | Covered by |
| --- | --- | --- | --- | --- | --- | --- |
| SY-01 | The A2A host-consumer token | HS256 (`jsonwebtoken`) | `src/lib/agentic/a2a/host-consumer.ts` | Us | No | None needed |

## Symmetric cryptography and hashes

None of these needs to change. The best known quantum attack roughly halves the
strength of a symmetric key or a hash, and each of these keeps a wide margin.
`docs/post-quantum-cryptography-design.md` forbids changing them.

| Purpose | Algorithm | Where |
| --- | --- | --- |
| Field encryption at rest | AES-256-GCM | `src/lib/security/encryption.ts` |
| Wrapping each workspace's data key | AES-256-GCM under the master key | `src/lib/security/tenant-key-manager.ts` |
| Key derivation and keyed digests: subkeys, lookup hashes, change digests, sampling seeds, the answer seal, the MCP exchanged token, the PM public intake form token, the PM calendar connection's state cookie, the PM Slack connection's state cookie, the SSO flow cookie | HKDF-SHA256, HMAC-SHA256 | `deriveSubkey`, `hashForLookup`, `keyedChangeDigest` and their callers |
| Outbound and inbound webhook signatures | HMAC-SHA256 | the audit stream (`src/app-layer/events/audit-stream.ts`), automation webhooks (`src/app-layer/automation/action-executor.ts`) and the inbound verifiers (Slack's to the PM module: `src/lib/pm/chat/slack/signature.ts`; the PM module's email webhook: `src/lib/pm/intake/email/svix.ts`) |
| The session cookie | JWE, `dir` with A256GCM (NextAuth) | `src/auth.ts` |
| Passwords | bcrypt, cost 12 | `src/lib/auth/` |
| Bearer tokens stored hashed, the audit hash chain, evidence and export digests | SHA-256 | Throughout |
| MFA codes | TOTP, HMAC-SHA1 (RFC 6238); the secret AES-256-GCM at rest | `src/lib/security/totp-crypto.ts` |
| Breached-password check | SHA-1 prefix, k-anonymity (`crypto.subtle.digest`) | `src/lib/security/password-check.ts` |
| Rate-limit keys | SHA-256 (`crypto.subtle.digest`) | `src/lib/rate-limit/`, `src/lib/auth/` |

## How the list is held

`tests/guardrails/cryptography-inventory.test.ts` reads, from the TypeScript
syntax tree rather than the text:

- every `.ts`, `.tsx`, `.js` and `.mjs` file under `src/` and `scripts/` that
  git lists, tests excluded;
- the compiled modules of `@rodnapamet/scanent-contract`, whose signature checks
  `src/` re-exports.

It counts as a use any of these:

- a public-key function of `node:crypto` (signing, verification, key creation,
  key agreement, key encapsulation, certificates), imported or called;
- any Web Crypto `subtle` operation but `digest`;
- an import of a signature or token library;
- in Inflect's own files, a string literal naming a signature, key-agreement or
  token algorithm.

Every file with a use must be listed in the test's `CLASSIFIED_SITES` under one
of the rows above, every listed file must still contain one, and every row it
names must be in this document. The deploy scripts (PK-01, PK-02, PK-08, PK-14,
PK-15) are shell and configuration, which the check does not read; they are
listed here by hand.

**Adding a public-key use** means adding a row here (or choosing an existing one)
and the file to `CLASSIFIED_SITES` in the same pull request.
