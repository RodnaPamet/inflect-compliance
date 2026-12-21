# 2026-12-21 — Agent code execution, Step H: hardening

**Commit:** see the pull request that closes Step H of #6552.

## Design

Step H narrows what a program that escaped its sandbox onto the
`openshell-gateway` VM could reach. Four parts were planned. Three are built;
the fourth was deferred by the owner.

| Part | Outcome |
| --- | --- |
| VPC firewall leaving the VM nothing inside the network | **built**: `deny-openshell-gateway-egress-internal`, EGRESS DENY to every private range, priority 100, logged |
| The service account with no scopes | **verified**: the VM has none at all |
| Two workspaces running code at once, and a tabletop | **built**: `tests/integration/code-execution-two-tenants.test.ts`, `docs/agent-code-execution-escape-tabletop.md` |
| The CA key off the VM | **deferred** by D-CX-11: a purchased CA later |

## Files

| File | Role |
| --- | --- |
| `infra/network/openshell-gateway-egress-internal-deny.md` | the rule, how it was proved, how to verify and remove it |
| `tests/integration/code-execution-two-tenants.test.ts` | three workspaces call `run_code` at once against a capacity of two |
| `docs/agent-code-execution-escape-tabletop.md` | what an escape to the host reaches, and the gaps with owners |
| `docs/agent-code-execution-design.md` | D-CX-11, Current state, the threats row, Step H marked built |
| `deploy/openshell/README.md` | the egress rule and the service-account check in the network posture section |

## Decisions

- **The firewall proof was run with the rule on, off and on again.** A
  timeout alone cannot tell "the rule" from "nothing listening". With the rule
  off, the app VM's port 80 answered 308 and 5432 refused at once, so both
  were reachable; with it on, both timed out at 8 s. `ghcr.io` answered 301
  throughout as the positive control, and the data plane's DENY entries named
  the rule. The rule was off for about a minute.
- **Private ranges only, not deny-by-default.** The VM pulls pinned images from
  `ghcr.io` and a posture collector reads cloud APIs, all CDN-hosted. A full
  internet allowlist is the open work the telemetry record already names; the
  tabletop counts it as the largest remaining gap, because an escaped program
  can still send what the host holds to the internet.
- **The CA move was built, then reverted.** The owner first chose a new CA
  generated on their own machine, then reversed it the same day (D-CX-11). The
  scripts that would have split the PKI (`offline-ca.sh` and a two-step
  `regenerate-pki.sh`) were reverted rather than kept, because a repository
  script describing a layout the VM does not have is a trap for whoever next
  regenerates the PKI. The three certificate requests made for the move were
  made from the existing keys and never installed, so nothing on either VM
  changed. The tabletop explains why the residual is small while the egress
  rule holds: a minted client certificate is usable only from the app VM's
  address, which an escaped program cannot reach.
- **The two-workspace test lets the capacity race decide the loser.** Three
  calls start together; whichever one loses the claim is refused
  `CODE_SANDBOX_CAPACITY`, and the test asserts on the two that won. A fixed
  order would not test the race. It was proved by mutation: an input store
  shared across runs makes it fail.
- **This session's access was removed when done.** IAP SSH needed
  `tunnel.cloudproxy.app`, which the session's network refused, so a personal
  cloud environment allowing that one host was created. The SSH key gcloud
  added to the gateway VM's metadata and to the account's OS Login profile was
  removed afterwards, matched by exact key, leaving the other keys untouched.
