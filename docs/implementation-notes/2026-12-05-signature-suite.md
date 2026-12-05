# 2026-12-05 — One signature module (post-quantum step 3, #6088)

## Design

`src/lib/security/signature-suite.ts` is the one place Inflect signs and
verifies with a key of its own. A suite names its algorithms:

| Suite | Signature | Verifies when |
| --- | --- | --- |
| `ed25519` | 64 bytes | the Ed25519 signature does |
| `ml-dsa-65` | 3,309 bytes | the ML-DSA-65 signature does |
| `ed25519+ml-dsa-65` | 3,373 bytes, Ed25519's first | both do, over the same message |

`signWithSuite(suite, message, privateKeys)` and
`verifyWithSuite(requiredSuite, message, signature, publicKeys)` take bytes;
`signHexWithSuite` / `verifyHexWithSuite` take the lowercase hex the A2A
formats carry. The A2A receipt, agent card and invitation acceptance now call
the hex pair with `ed25519`. No format, wire or stored value changed.

## Files

| File | Role |
| --- | --- |
| `src/lib/security/signature-suite.ts` | The module |
| `src/lib/agentic/a2a/receipt.ts`, `own-card.ts`, `invitation.ts` | Sign and verify through it, under `ed25519` |
| `tests/unit/security/signature-suite.test.ts` | ACVP vectors, every suite pair, the hybrid's halves, key kinds, the hex spelling |
| `tests/fixtures/ml-dsa/ml-dsa-65-acvp.json` | A subset of NIST's ACVP ML-DSA-65 key-generation and signature-verification vectors |
| `docs/cryptography-inventory.md`, `tests/guardrails/cryptography-inventory.test.ts` | Row PK-17 for the module |

## Decisions

- **The verifier names the suite; nothing reads it from the signed thing.**
  The suite is a parameter of `verifyWithSuite`, never a field it parses, so a
  later format that carries an algorithm label still has to be checked against
  what the verifier requires (no downgrade).
- **Exact length per suite.** The hybrid is a plain concatenation, which is
  unambiguous only because each algorithm's length is fixed. A signature of any
  other length is refused before any key is used, so an Ed25519 signature
  cannot pass a hybrid check, and no trailing bytes are tolerated.
- **A key is used only as its own algorithm.** Each key must have the
  `asymmetricKeyType` of its position, and be private to sign and public to
  verify. An ML-DSA key in the Ed25519 position, or a private key handed to the
  verifier, signs nothing and verifies nothing.
- **Signing throws; verifying never does.** A missing or wrong signing key is a
  programming error. A verifier sees untrusted input, so every failure is
  `false`, as the A2A verifiers already were.
- **No context string.** FIPS 204 allows one; nothing here needs it, and adding
  one later is a new suite rather than an option on this one. The ACVP vectors
  with a context are run against Node's `crypto.verify` directly, which is what
  the module calls.
- **Vectors check the runtime, not a library.** The module adds no dependency,
  so the published vectors are what show that Node's ML-DSA-65 is FIPS 204's:
  seed to public key (through the seed-only PKCS#8 form of the IETF ML-DSA key format), and valid and
  modified signatures.
- **Key material stays where it was.** `a2a/signing-key.ts` still builds the
  Ed25519 key from its seed; holding an ML-DSA key per workspace is step 5.
