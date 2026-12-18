# 2026-12-18 — The harness scanner reads the OpenShell gateway, in test runs only

## Design

scanent 0.30.0 (scanent #8, its PRs #152 and #153) reads an OpenShell gateway
over gRPC with mutual TLS. This change moves Inflect's scanner on the app VM
to that release and wires the source for a TEST RUN, not for the schedule.

```
Scanner VM workflow
  configure ── stage-config.sh writes config.json            (schedule)
              and config.openshell.json = config.json + the gateway source
  openshell-dry-run ── identity check (files, owner, mode, expiry, pair, signer)
                       └─ scan --dry-run --config config.openshell.json
                            harness-scanner (uid 65532, internal network)
                              └─ CONNECT <gateway DNS name>:17670
                                   harness-egress: EGRESS_ALLOW host:17670,
                                   EGRESS_PRIVATE_CIDR_ALLOWLIST 10.132.0.28/32
                                     └─ gateway VM (mTLS, OU=openshell-user)
```

The schedule's `config.json` does not name the gateway. The proxy admits it for
both configurations, because the two share one proxy, and `configure` holds
`EGRESS_ALLOW` equal to the hosts of the two configurations together.

## Files

| File | Role |
|---|---|
| `deploy/docker-compose.harness-scanner.yml` | scanent 0.30.0 by index digest; both containers as uid 65532; the identity directory mounted read-only into the scanner; the gateway on `EGRESS_ALLOW` by name and port, and its /32 on `EGRESS_PRIVATE_CIDR_ALLOWLIST`; rollback notes |
| `deploy/harness-scanner/config.openshell-source.json` | The gateway source: endpoint, the /32, `servername`, the three files |
| `deploy/harness-scanner/stage-config.sh` | Also writes `config.openshell.json` |
| `deploy/harness-scanner/remote.sh` | `openshell-dry-run`; `configure` refuses a VM where an account or group holds uid 65532, checks both configurations and makes the identity directory; `preflight` reports the uid and the identity |
| `deploy/harness-scanner/vm.sh`, `.github/workflows/scanner-vm.yml` | The new action and the second staged configuration |
| `deploy/openshell/README.md` | The certificate section: P-256 key owned by 65532, the measured CN, the issuing sequence, the test-runs-only decision |
| `deploy/harness-scanner/README.md` | The new action and when to use it |
| `docs/agentic-harness-scanner-dpia.md` | R-OS2 narrowed by the two decisions |
| `docs/agent-harness-scanner-onboarding.md` | The key-file rule scanent enforces |

## Decisions

- **Test runs only (owner decision 2026-12-18).** scanent cannot schedule one
  source apart from the others, the gateway VM is stopped most of the time,
  and an idle gateway has no sandboxes. In the schedule, the gateway would read
  UNREACHABLE on most days, and an incomplete `runtime` source (an
  identity-bearing kind) marks the whole scan incomplete. The month's
  `AGENT_HARNESS_SCANS` evidence would then stay NEEDS_REVIEW and
  `ORPHAN_CREDENTIAL` could neither open nor close. A second configuration
  read by its own action keeps the schedule's evidence as it is.
- **uid 65532 (owner decision 2026-12-18).** scanent opens the key only when
  `mode & 077` is zero and the file is not a link, so the worker's group seam
  (`root:65533`, `0440`) is refused and the key must belong to the scanner's
  uid. The image's 1000 is the kind of number a GCE host gives a login account
  (uid 1001 on the app VM is `user`), and the holder of the scanner's uid on
  the host could also read the container's environment. 65532 is above the
  login range, and `configure` checks it rather than assuming it.
- **The gateway by its zonal internal DNS name.** The proxy refuses an IP
  literal. The server certificate names `openshell-gateway`, `localhost`,
  `127.0.0.1` and the address, not the DNS name, so the source sets
  `servername: openshell-gateway`. `.internal` names pass scanent's endpoint
  rule once the source names a private CIDR.
- **One /32, not the subnet.** `EGRESS_PRIVATE_CIDR_ALLOWLIST` applies to every
  host on the list, so it is kept to the gateway's one address.
- **The identity is checked before the scan, on the host.** scanent reports a
  bad key as AUTH_FAILED, which reads the same as a gateway that refused the
  certificate. `openshell-dry-run` names the cause first (absent, a link, the
  wrong owner, readable by others, expired, not a pair, another CA). It prints
  names, modes, owners, the subject and the expiry, never a file.
- **EC P-256 for the key**, as scanent's guidance gives and as the gateway's
  CA and server keys already are. The earlier procedure said RSA 2048; nothing
  had been issued from it.
- **Rollback below 0.30.0 is a revert, not two digests.** An earlier proxy
  refuses a `host:port` entry and does not start, and an earlier image refuses
  `config.openshell.json`, so `configure` would stop.
- **Verified here:** the registry resolves `scanent:0.30.0` to the digest
  scanent sent, and scanent 0.30.0 built from its tag accepts both staged
  configurations and prints the overlay's `EGRESS_ALLOW` exactly. The cosign
  signature was verified by scanent's maker, not here.
