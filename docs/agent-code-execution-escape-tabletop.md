> **Status: historical record (2026-12-21)** — a tabletop walk-through of a
> sandbox escape on the OpenShell gateway VM, written for agent code execution
> Step H (#6552). The current design is
> [`agent-code-execution-design.md`](./agent-code-execution-design.md); the
> host's current configuration is `deploy/openshell/README.md`.

# Tabletop: a model-written program escapes its sandbox

An exercise on paper, not a drill. It asks what an attacker holds at each
point if the sandbox fails, using the host as it was configured on
2026-12-21, after Step H's changes. Where a fact was measured that day, the
measurement is named.

## The scenario

A prompt-injected run on the Tool Runner calls `run_code` with a program that
exploits a kernel or container-runtime flaw and gets **root on
`openshell-gateway`**, the VM that runs every code sandbox. The run itself
reached `run_code` legitimately: the workspace's switch, the plan, the agent's
grant and an approved profile all allowed it. So the four keys did their job
and the sandbox is the control that failed.

## What it reaches on the host

| Asset | Reached? | Why |
| --- | --- | --- |
| The Docker socket | **yes** | root on the host; the gateway drives sandboxes through Docker |
| Every live sandbox on the VM | **yes** | the same socket. At most 2 code sandboxes exist at once, deployment-wide, and posture collector sandboxes when a scan runs |
| Those sandboxes' inputs | **yes** | another run's staged tool results, if one is live at the same time. At most one other workspace's (capacity 2 deployment-wide, 1 per workspace) |
| The gateway's server key and JWT signing key | **yes** | on the host's disk, mode 0400 root |
| **The gateway's CA key** | **yes, by D-CX-11** | Step H planned to move it off the VM; the owner deferred that until a purchased CA (2026-12-21) |
| A Google service-account token | **no** | the VM has no service account (re-checked 2026-12-21: `instances describe` returns no `serviceAccounts` key), so the metadata server issues no token |
| The app VM, its database, Redis, PgBouncer | **no** | `deny-openshell-gateway-egress-internal` denies all egress to the private ranges. Probed 2026-12-21 with the rule on and off: the app VM's 443, 80 and 5432 time out only with it on, and the data plane logged each DENY |
| Any other VM in the project | **no** | the same rule covers all of `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` |
| The application's encryption keys or `.env.prod` | **no** | they are only on the app VM, a separate machine |
| The public internet | **yes** | outbound to the internet is open (images pull from `ghcr.io`). The only internet destination denied is NVIDIA's telemetry sink |

## What the CA key is worth to it, given the firewall

With the CA key it can mint any certificate the gateway and the app trust:

- **A client certificate** (`OU=openshell-user`) is accepted by the gateway
  only on port 17670, which only the app VM can reach (`allow-openshell-gateway-from-app`,
  `10.132.0.3/32`). From the internet it is refused by the ingress deny. So a
  minted client certificate buys nothing beyond the root it already has on
  the host, unless it is carried to the app VM, which it cannot reach.
- **A server certificate** for `openshell-gateway` would let it impersonate the
  gateway to the app, but only from a position between the app VM and the
  gateway. It has no such position without a second foothold.

So, bounded by the egress rule, the CA key on the host is a small residual
today. It grows if the firewall is ever loosened, or if the certificates are
trusted anywhere else.

## Exfiltration

The program has no network inside the sandbox. Once on the host, it has the
internet. What is worth sending is what the host holds: the sandboxes' inputs
(at most one other workspace's staged tool results at that moment) and the
keys above. **There is no deny-by-default internet egress on this host**, so
nothing stops the send. That is the largest gap this exercise found.

## Detection

- **The firewall's DENY log** fires the moment the program tries the network.
  Every attempt to reach the app VM or another private address is logged,
  attributed to the rule. **Nothing alerts on it yet.**
- **The over-running alert** (`infra/alerts/policies/openshell-gateway-overrunning.json`)
  fires if the VM stays up over two hours, which an attacker keeping the host
  alive would trigger.
- **Gap: the VM writes nothing to Cloud Logging.** It has no service account
  and no Ops Agent, so its journal, Docker events and the gateway's own logs
  are visible only on the host, which the attacker controls.
- **Inside the product:** the run's ledger records the `run_code` call and its
  output as the guard released it. An escape that never returns output looks
  like a call that failed or timed out.

## Containment

1. **The kill switch** (tenant or platform scope) deletes every live code
   sandbox of its scope after the kill commits (D-CX-5), so no new program runs
   for that agent or workspace.
2. **Stop the VM.** `gcloud compute instances stop openshell-gateway`. Every
   code call then refuses `SANDBOX_UNREACHABLE` and nothing runs anywhere
   else: the executor has no local arm.
3. **Turn code execution off deployment-wide** with `AGENT_CODE_EXECUTION=0`,
   or with the brake `CODE_EXECUTION_ACTIVE` for a code change, so the gateway
   is not started again by a run.

## Recovery

- **Rebuild the host**, not clean it: root on the host means the disk is not
  trusted. Recreate the VM from the README's provisioning, with deletion
  protection lifted deliberately.
- **New PKI** with `regenerate-pki.sh --force` on the new host, then re-issue
  the app worker's and the harness scanner's client certificates. Their keys
  are on the app VM and were never on this host, so they are not compromised;
  only new certificates are needed.
- **Tell the workspaces whose inputs were on the host at the time.** The
  leases and the run ledger name which runs had a live sandbox.

## Gaps, and who owns them

| Gap | Owner | Status |
| --- | --- | --- |
| The CA key is on the host | owner | deferred to a purchased CA (D-CX-11) |
| No deny-by-default internet egress | engineering | open; the telemetry record names it |
| No alert on the egress rule's DENY entries | engineering | open |
| The VM writes nothing to Cloud Logging | engineering | open; needs a service account with only the logging writer role, a decision because "no service account" is a control in its own right |
