# 2026-12-18 — The harness scanner's OpenShell credential

## Design

scanent is building the OpenShell source (#3936, `runtime` kind under #3924's
D1). It reads `ListSandboxes`, `GetSandbox` and `GetSandboxPolicyStatus` on
Inflect's own gateway, and it needs an identity the gateway accepts. The
gateway has no read-only identity to give:

```
bearer (OIDC)  scope-checked per the proto's annotations   NOT CONFIGURED
mTLS           role-checked on the certificate's OU         the only live path
               OU=openshell-user → create / exec / delete   no read-only role
```

`sandbox:read` therefore binds nothing on the transport that works. The DPIA's
"third mechanism" — the gateway refusing a mutation from a correctly scoped
credential — exists only on the bearer path.

The owner chose a scanner-specific mTLS client certificate over standing up
OIDC for the pilot. It is write-capable. What keeps the scanner to reads is its
declared request list and the manifest hash. The DPIA records the residual as
R-OS2. The certificate is documented but **not issued**: it waits for the
scanent release that carries the source and admits a non-443 port through its
egress proxy.

Reading the vendored v0.1.10 proto for this also found that
`SandboxSpec.environment` (field 5, `map<string,string>`) is not annotated
secret and comes back on both `ListSandboxes` and `GetSandbox`. The DPIA and
the onboarding guide now name it, and the source skips it at decoding.

## Files

| File | Role |
|---|---|
| `deploy/openshell/README.md` | New section: the scanner's certificate — subject, lifetime, host directory, the CSR sequence, and the four changes still needed before use; "What regenerating costs" brought up to date |
| `docs/agentic-harness-scanner-dpia.md` | Credential sentence covers mTLS; the third mechanism qualified to the bearer path; `environment` added to "Received and not kept"; new gap R-OS2 |
| `docs/agent-harness-scanner-onboarding.md` | The OpenShell credential split by authentication mode; the environment-variables note |

## Decisions

- **Its own certificate, not the worker's.** The worker's directory
  (`/etc/inflect/openshell`) is mounted by the worker alone, and a guard holds
  that. A separate certificate can expire without taking the collectors down
  with it. The scanner's goes in `/etc/inflect/harness-scanner/openshell`.
- **90 days, where the worker's is 365.** OpenShell has no revocation. Retiring
  one certificate early means regenerating the CA, which also invalidates the
  worker's. For a write-capable key held only by a request list, expiry is the
  only retirement that touches nothing else, so the window is short. Expiry
  fails closed, as UNREACHABLE.
- **The CN is distinct, and that is unmeasured.** `whoami` says the role comes
  from the OU, but `regenerate-pki.sh` says the gateway authorises on CN and OU
  together. The first handshake settles it. The fallback is
  `CN=openshell-client` with the scanner's own key, recorded as a loss of
  attribution by subject.
- **A file, not an env secret.** This differs from scanent's default ("goes into
  the production environment's secrets") and follows the owner's 2026-10-30
  decision for the worker's key. The key is created on the app VM; only the CSR
  and the certificates move.
- **gid 1000 is checked, not assumed.** The scanner runs as `1000:1000`. On a GCE
  image, an SSH-provisioned login account can hold the same gid.
- **Not issued now.** A certificate with no consumer is a write-capable key
  sitting idle for its whole lifetime. It is issued together with the proxy
  change, the overlay's `EGRESS_ALLOW` / `EGRESS_PRIVATE_CIDR_ALLOWLIST` entries
  and the mount.
- **When to read is left open, deliberately.** The gateway is TERMINATED most of
  the time, and when it is idle it has no sandboxes, because each collection
  deletes its own. A scheduled scan sees UNREACHABLE or an empty list unless it
  runs during a collection. That is a decision for switching the source on, not
  for issuing the certificate.
