# `deny-openshell-gateway-egress-internal` — the gateway VM reaches nothing inside the network

Created 2026-12-21 for agent code execution Step H (#6552,
`docs/agent-code-execution-design.md`). Recorded here because a cloud resource
nobody can find in the repository is a resource nobody will maintain, the same
reason `egress-telemetry-deny.md` exists.

## Why

`openshell-gateway` runs model-written programs in sandboxes. If one ever broke
out onto the host, the next thing worth reaching is the rest of the network:
the app VM's database, Redis, PgBouncer and its own services. Before this rule
the VM's outbound traffic to the VPC was open, because GCP allows all egress by
default and nothing narrowed it for this host.

Inbound was already deny-first (`deny-openshell-gateway-ingress` at 100, with
the app VM and IAP allowed above it at 90). This is its outbound twin.

## What it is

| | |
| --- | --- |
| kind | VPC firewall rule |
| name | `deny-openshell-gateway-egress-internal` |
| network | `default` |
| direction | `EGRESS` |
| action | `DENY`, all protocols |
| destinations | `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` |
| target | network tag `openshell-gateway` (only that VM carries it) |
| priority | 100 |
| logging | **on**, all metadata |

**What it leaves open, on purpose:**

- **Replies to inbound calls.** VPC firewalls are stateful, so the app VM's
  calls to 17670, 8081 and 9091 are answered.
- **The public internet**, so the gateway can still pull its pinned images from
  `ghcr.io` and reach the cloud APIs a posture collector reads. Narrowing that
  is the deny-by-default egress allowlist the telemetry record names as open
  work; it is not claimed closed here.
- **The metadata server** (169.254.169.254), which VPC firewall rules do not
  filter. The VM has no service account, so the metadata server holds no
  token for it.

## How it was verified (2026-12-21)

From the gateway VM, with the rule ON, then OFF for about a minute, then ON
again. Without the OFF run, a timeout could be "nothing listening" rather than
"the rule"; with it, the probe discriminates.

```
                      rule ON              rule OFF            rule ON again
app VM 443           000 at 8.0s          000 at 0.006s       000 at 8.0s
app VM 80            000 at 8.0s          308 at 0.001s       000 at 8.0s
app VM 5432 (tcp)    no connect (8s)      refused at once     no connect (8s)
https://ghcr.io      301                  301                 301        <- positive control
```

From the app VM, `http://10.132.0.28:8081/readyz` answered `200`, so inbound
and its replies are unaffected.

GCP's own view of the VM lists the rule
(`compute instances network-interfaces get-effective-firewalls`), and the data
plane names it:

```
DENIED  10.132.0.28 -> 10.132.0.3:5432
DENIED  10.132.0.28 -> 10.132.0.3:80
DENIED  10.132.0.28 -> 10.132.0.3:443
        rule_details.reference = network:default/firewall:deny-openshell-gateway-egress-internal
```

## How to verify it again

From the gateway VM (IAP SSH), with a positive control:

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' https://ghcr.io/                    # expect 301
curl -sk -o /dev/null -w '%{http_code} %{time_total}\n' --max-time 8 http://10.132.0.3/   # expect 000 at 8s
```

And the attributable form:

```bash
gcloud logging read 'logName="projects/hazel-design-419410/logs/compute.googleapis.com%2Ffirewall"
  AND jsonPayload.rule_details.reference="network:default/firewall:deny-openshell-gateway-egress-internal"' \
  --freshness=30m --format='table(timestamp,jsonPayload.disposition,jsonPayload.connection.dest_ip,jsonPayload.connection.dest_port)'
```

## To remove it

```bash
gcloud compute firewall-rules delete deny-openshell-gateway-egress-internal
```

Removing it restores the VM's outbound reach into the whole VPC. Disabling it
(`--disabled`) does the same while keeping the definition.
