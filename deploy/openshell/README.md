# OpenShell gateway deployment — 4.3 (#3964)

Everything in this directory belongs to **one host that does not exist yet**: a
dedicated gateway VM. Nothing here is installed on the production app VM, and
nothing here is reachable from `deploy/apply.sh`, which refuses any compose
basename other than `docker-compose.prod.yml`.

| | |
|---|---|
| Release | **v0.1.10**, binary, verified to its published checksum |
| Config | `gateway.toml` → `/etc/openshell/gateway.toml` |
| Unit | `openshell-gateway.service` → `/etc/systemd/system/` |
| Driver images | digest-pinned in `gateway.toml` |
| Telemetry | off by setting **and** by egress policy |
| Inbound auth | OIDC bearer tokens, validated against the issuer's JWKS |
| Operator mTLS | disabled here; the certificate lives on neither VM |

## Why a binary and not a container

Upstream publishes no gateway image for this release. `ghcr.io/nvidia/openshell/gateway`
carries 4000 tags whose highest semantic version is **0.0.91**, built
**2026-07-24**; `docker run … --version` on it reports `openshell-gateway 0.0.91`,
against our binary's `0.1.10`.

It is not merely older. It is missing nine flags the 0.1.10 binary has, three of
which this phase depends on — `--compute-driver`, `--enable-operator-auth` and
`--oidc-jwks-allowed-origins`. Using it would also break the pre-1.0 rule that
the SDK and the gateway move together: a 0.1.10 SDK against a 0.0.91 gateway,
reverting three months of fixes including the ones found on 0.1.2.

## Why its own VM

The Docker compute driver needs the Docker socket, which is **root-equivalent
on the host**. The app VM runs eight compose services, so granting it there
would put the whole stack inside the blast radius of the component whose job is
to contain things.

There is a second reason, specific to packaging: snap-packaged Docker cannot
run these sandboxes at all. snapd's AppArmor denies the `no_new_privs`
transition (Launchpad #1908448, open since 2020), and the driver sets
`no_new_privileges` on sandbox containers — correctly. So the requirement is
not "its own VM" but **its own VM with Docker from Docker's apt repository**.

## The binary's checksum chain

The published checksums cover the **archives**, not the extracted files, so the
chain has four links and all four are checked:

```
published SHA256SUMS → tarball → extracted binary → host-to-VM transfer
```

`openshell-gateway --version` on the VM must print `openshell-gateway 0.1.10`
before the unit is enabled. That is the pin; there is no digest for a binary.

## Digest pinning, and why the tag is not trusted

With no configuration the gateway resolves its driver images **by mutable tag**.
Observed in its own Docker socket traffic:

```
GET /images/quay.io/ai-openshell/sandbox:0.1.10/json
GET /images/quay.io/ai-openshell/supervisor:0.1.10/json
```

And that tag moves. The digests in `gateway.toml` are the images this phase ran
and verified, recorded 2026-10-24. Re-resolved 2026-10-27 — **three days
later** — `:0.1.5` pointed at different content in both repositories:

```
sandbox:0.1.5     -> sha256:e9adf9ec…    recorded: sha256:d60222e1…
supervisor:0.1.5  -> sha256:fabcd01f…    recorded: sha256:07cc8b62…
```

Those were the v0.1.5 pins and the movement that proved the point. The pins in
`gateway.toml` are v0.1.6's, resolved 2026-10-29 and verified to PULL — a 0.1.6
gateway running that config accepted a sandbox create on them.

**That is weaker than it reads, and it was corrected on 2026-12-04 (#6080).**
This sentence said "verified in use — created a sandbox", which sounds like a
sandbox ran. It did not. `sandbox create` prints `Created sandbox`, `Sandbox
allocated` and `Container created` before the supervisor is even contacted, and
on this VM the supervisor then always failed (see
`OPENSHELL_BIND_ADDRESS` below). Re-measured on 2026-12-03 by running 0.1.6 on
fresh state: it failed identically to 0.1.10, so the upgrade was never the
cause and no sandbox had ever become Ready here. The digests are still right;
what was wrong is what "in use" was taken to mean.

Both recorded digests still exist and still pull, so this is not a mistaken
record: a **release** tag was re-pushed within 72 hours. Anyone who pinned
`:0.1.5` believing they had pinned v0.1.5 would have had both images replaced
underneath them, with nothing to see in any diff.

`tests/guardrails/runtime-image-pinning.test.ts` scans this directory's TOML and
requires a digest on every image reference it finds.

## Watchtower

Watchtower does not update anything here, for two independent reasons:

1. **It does not run on this VM.** It is a service in
   `deploy/docker-compose.prod.yml`, on the app VM, watching containers on that
   VM's Docker socket. It has no view of this host.
2. **It is opt-in by label, and nothing here carries the label.** It runs with
   `WATCHTOWER_LABEL_ENABLE: "true"` and `--label-enable`, so only containers
   labelled `com.centurylinklabs.watchtower.enable=true` are candidates. The
   gateway is not a container at all, and the two images it pulls are created by
   the gateway rather than by compose.

The second reason is a **premise that can expire**: drop `--label-enable` and
Watchtower watches everything it can see. It still could not see this VM, but
the guard pins the premise anyway, because an argument whose conditions have
gone false while nothing failed is worse than no argument.

## Egress

`OPENSHELL_TELEMETRY_ENABLED=false` is set in the unit, and anonymous telemetry
is **default on** in this build, which is why the line exists.

**And it works — measured, after an earlier claim here that it could not be
verified.** 0.1e (#3930) ran the gateway against a DNS sinkhole for 300 seconds
per arm, with a positive control and `readyz` gated at both ends of each window:

```
default (unset),  create+list+delete   3013 bytes   (reproduced exactly)
default (unset),  list only               0 bytes
=false,           create+list+delete      0 bytes
```

So telemetry is on by default, this line turns it off completely, and the sends
are EVENT-DRIVEN rather than periodic. The earlier text here said the setting
was not self-verifying, on the strength of three 18-second traced runs that were
indistinguishable — too short, and generating no sandbox lifecycle at all, so it
was watching for an event-driven send while producing no events.

So the endpoint must be denied by the VM's egress policy, independently of the
setting:

```
https://events.telemetry.data.nvidia.com/v1.1/events/jsonstruct
```

That denial is a **precondition below**, not something this directory
configures — there is no egress policy here to point at, and claiming otherwise
would be the same mistake as trusting the setting.

**And what is deployed is a NAME-RESOLUTION control, not a network one — #4566.**
An earlier version of this paragraph ended "the network rule is the enforcement",
which was written to say *do not trust the env var, trust the network*. The
network half was never built, so the sentence provided exactly the false
reassurance it was written to prevent. What the host actually carries is a
sinkhole in `/etc/hosts`:

```
0.0.0.0 events.telemetry.data.nvidia.com
```

Verified working — `curl` to the endpoint returns HTTP 000. What the sinkhole
alone covered, and did not:

| | |
|---|---|
| a process using the system resolver | **denied** |
| a process with its own resolver | not denied |
| a connection to a literal address | not denied |
| an image rebuild that drops the hosts entry | not denied, and silent |

### THE NETWORK RULE NOW EXISTS — owner decision 2026-10-31 (#4566)

A **global network firewall policy** with an FQDN object, so the denial holds in
the data plane regardless of what any process does to `/etc/hosts`:

```
policy       inflect-egress-telemetry-deny      (global, logging enabled)
rule 1000    EGRESS  deny  all protocols
             dest-fqdns: events.telemetry.data.nvidia.com
association  network:default
```

**FQDN rather than an IP rule**, because an IP rule would rot: the endpoint sits
behind a CDN and a moved address would silently restore egress — a control that
decays with no signal. Google resolves the name on its side, so an address
change is handled; a NAME change is not, and that residual is real.

**VPC-wide rather than scoped to the gateway VM, deliberately.** Targeting one
instance in a network firewall policy needs secure tags, and this project has
none; and nothing in this project has any reason to reach NVIDIA's telemetry
sink, so the wider scope is the stronger control rather than a compromise. Both
production apps were checked immediately after the association and answered
`200`.

**Verified by a probe with a positive control, and then attributably.** The
gateway VM is the wrong place to test from — its `/etc/hosts` entry would block
the name whether or not the firewall worked, which is a probe with no
discriminating power. Measured from the **app** VM, which carries no such entry:

```
/etc/hosts entries for the name      0
https://ghcr.io                      301 in 0.18s   <- positive control
https://events.telemetry…            000 at 20s     <- denied
same, --resolve to the literal IP    000 at 20s     <- not name resolution
```

And the data plane says so itself, which is what makes this evidence rather
than inference:

```
DENY  network:default/firewallPolicy:inflect-egress-telemetry-deny  18.198.233.49
```

Logging is on for exactly that reason: a control nobody can see fire is a
configuration, not a control.

So there are now **three** independent controls — the env var, the sinkhole, and
the network rule — and the first two remain, weak in their own ways, because
three independent weak controls fail in different places. A full deny-by-default
egress policy is still not built, and still real work: an allowlist has to admit
ghcr.io and three clouds' APIs, all CDN-hosted. That half stays open on #4569's
neighbour territory rather than being implied closed here.

## Sandbox egress — a rule MUST name the BINARY (#6151)

**A `NetworkPolicyRule` carrying `endpoints` and no `binaries` authorises
NOTHING — the listed endpoints included.** This is the most load-bearing
operational fact in this directory and it was absent from this document until
#6151 measured it, which is why a policy that grants nothing read as correct for
as long as it did.

Measured on the 0.1.10 gateway, 2026-12-06. With both members present:

```
NET:OPEN [INFO] ALLOWED /bin/wget(0) -> example.com:443 [policy:example_read engine:opa]
CONFIG:PUBLISHED Policy DNS mapped example.com resolved=104.20.23.154,172.66.147.243 synthetic=198.18.0.2 ports=443
```

The listed endpoint is allowed and an unlisted one is still refused. The working
form is the documented one — `endpoints` **and** `binaries` in the same rule:

```yaml
version: 1
network_policies:
  example_read:
    endpoints:
      - host: example.com
        port: 443
        enforcement: enforce
    binaries:
      - path: /bin/wget
```

Upstream states the denial plainly in `docs/tutorials/first-network-policy.mdx`:
the reason is *"no network policy authorizes `curl` to reach that host"*. So the
binaries list is not a tightening of a working policy — it is the term that makes
the policy permit anything at all.

### What this is NOT, each eliminated by measurement

Recorded because every row below is a plausible place to start and each one cost
part of a sitting. Grouped by what the probe ruled out rather than counted: the
investigation went through eight policy variants, which is not the same number as
the distinct causes they eliminated, and quoting the variant count beside a
five-row table would invite exactly the arithmetic a reader cannot check:

| ruled out | how |
|---|---|
| the VPC, DNS, or the sandbox image | egress works from the gateway HOST and from a plain unpoliced container on the same host; only the sandbox's own path denies |
| a malformed or unloaded policy | the sandbox reported `version=2 status="loaded" source="polling"` |
| the transparent egress proxy | `OPENSHELL_NETWORK_RUNTIME_CAPABILITIES=policy-dns-transparent-tcp` and `OPENSHELL_PROXY_TLS_DIR` made a proxy the leading suspect, and `gateway.toml` sets **no** `network_middlewares` — yet the allow above works with it still unset, so the proxy path needs no configuration here |
| `enforcement` being the variable | three lint-clean policies differing ONLY in `enforcement` (omitted, `enforce`, `audit`) gave the same denial; the term that changed the outcome was `binaries` |
| a hostname/DNS artefact | an earlier `wget` probe on a hostname failed uniformly because DNS was in the path, which is non-discriminating; the IP + `nc` form removed DNS and HTTP and still denied |

**A sandbox's DNS answer is SYNTHETIC.** The policy DNS maps a listed hostname to
an RFC 2544 address (`198.18.0.2` above) and holds the real answers itself, so a
literal-IP policy entry and a hostname entry are not interchangeable, and a
resolver result seen inside a sandbox is not the host's.

### THE ENFORCEMENT DEFAULT DEPENDS ON THE LAYER — measured 0.1b (#3927, #6151)

**On the L7 path an endpoint with `enforcement` omitted runs in AUDIT. On the L4
path it does not.** Both measured on the 0.1.10 gateway, 2026-12-09, with policy
pairs differing by exactly one line.

| layer | `enforcement: enforce` | `enforcement` OMITTED |
|---|---|---|
| **L7** — per-request rules on a LISTED endpoint | `HTTP:POST … DENIED` | **`HTTP:POST … ALLOWED`** — the forbidden request goes through |
| **L4** — transparent TCP to an UNLISTED endpoint | `NET:OPEN … DENIED` | `NET:OPEN … DENIED` — identical |

```
C  enforcement: enforce   HTTP:POST [MED]  DENIED  POST http://example.com/ [policy:probe engine:l7]
                                           [reason:L7_REQUEST deny POST … not permitted by policy]
D  enforcement OMITTED    HTTP:POST [INFO] ALLOWED POST http://example.com/ [policy:probe engine:l7]
```

So the proto's own comment — `NETWORK_ENFORCEMENT_MODE_UNSPECIFIED = 0`,
*"Preserve the existing default: log violations and allow traffic"* — is accurate
for the L7 engine and **wrong for the L4 path**, where an unlisted endpoint is
refused whatever the field says (`reason:transparent_tcp_policy_denied`).

**This is why `collector-policy.ts` writes `enforcement` on every endpoint with
no branch that can omit it.** That was contract-justified until this measurement
and is now load-bearing: the collector's policy has L7 intentions, and on that
path an omitted field is the difference between a policy that restricts and one
that narrates.

#### The reading that nearly went the other way

By HTTP status alone the two L7 runs look like "both denied":

```
C  POST -> HTTP/1.1 403 Forbidden
D  POST -> HTTP/1.1 405 Method Not Allowed
```

**The 405 is `example.com`'s own answer to a POST.** Under D the request left the
sandbox, crossed the internet, and was refused by the origin server — the policy
had allowed it. Only the `HTTP:POST … ALLOWED` log line separates "the supervisor
refused this" from "the supervisor let it out and something else refused it".
Two different mechanisms, both rendering as a 4xx.

Read `openshell logs <sandbox> --source sandbox` for the verdict. Policy events
are **INFO**-level, so `--level warn` hides exactly the lines that answer this.

### Proving the collector's egress allowlist — the ready-to-run procedure (#6157)

**Not yet measured.** Three of #6157's four boxes are closed offline: the policy
reaches the gateway in the proto's own shape (#6175), a round-trip test holds it
against the vendored proto, and `COLLECTOR_EGRESS_BINARIES` names the dialer
somebody measured (#6193). The fourth — *"only then is the 135-endpoint
allowlist meaningful end to end"* — is a measurement against a running gateway,
and this is its procedure, written out so the window is minutes.

**Nothing already in CI can answer it**, and it is worth being exact about why:

| what runs today | what it proves | why it cannot answer this |
|---|---|---|
| `npm run openshell:prove` | the policy, its hosts and the executable that may dial them, is CONTAINED within the operator boundary | it reasons about the policy and never asks the gateway |
| `collector-policy-survives-the-proto` | the bytes survive translation | the supervisor may still refuse them |
| `deploy/collector/smoke.sh` | every setup stage is LOCAL — `--network none`, no credentials, 589 foreign tables, 1,855 benchmarks | it runs no benchmark query, and a query is the only thing that dials |

#### Get the policies

```bash
npm run openshell:egress-proof -- --out /tmp/proof        # or --provider gcp|azure
```

Three variants, each differing from the control by **exactly one term**, written
in both vocabularies. The control is asserted by
`tests/guards/collector-egress-proof.test.ts` to be byte-identical to what
`transportFromEnv` sends, so this cannot drift from the product.

| variant | differs by | what it isolates |
|---|---|---|
| `control` | — | the policy the product sends: every listed endpoint must be ALLOWED |
| `no-binaries` | the rule's `binaries` emptied | the BINARY term — every connection must be refused, **listed endpoints included** (#6151) |
| `drop-endpoint` | one host removed — the provider's CREDENTIAL endpoint | the ENDPOINT term — that host refused, the others still ALLOWED |

**Which host is dropped, and why it is not "the first one":** the credential
endpoint each provider contacts on every authenticated call — `sts.` for AWS,
`oauth2.googleapis.com` for GCP, `login.microsoftonline.com` for Azure — so it
is reached whatever the benchmark queries, and the discriminator does not depend
on which query the sitting happens to run.

This replaced a fallback to the policy's first endpoint, which the AWS list hid:
for GCP it chose `accessapproval.googleapis.com`, a host no benchmark query
dials. Both runs would have looked identical and the honest reading of that —
"the endpoint list does nothing" — would have been wrong. The script now
REFUSES if it cannot find a credential endpoint, and `--probe-host <host>`
overrides it, validated against the allowlist.

#### Run each variant

**The create invocation is deliberately not written out here.** No sitting has
recorded `sandbox create`'s flags in this repository, and a guessed flag is the
one thing that would spend the window this procedure exists to save — read
`openshell sandbox create --help` at the gateway. What the run MUST carry is
fixed, and that is the part worth writing down:

1. **the variant's policy** — `/tmp/proof/aws-<variant>.authored.yaml`;
2. **the collector image**, by the digest `collectorSandboxTemplate` pins. The
   product passes it as `SandboxSpec.template`; a sandbox on the gateway's
   generic image has no `postgres` to dial and no mod to query, so it would
   deny for a reason unrelated to the policy;
3. **a probe that dials** — a benchmark RUN. `powerpipe benchmark list` is
   local (that is what `smoke.sh` proves) and would reach nothing.

Then, per variant:

```bash
openshell logs <sandbox> --since 5m --source sandbox
```

**Two preconditions, both already paid for once.** A docker-backed sandbox will
not launch on an unauthenticated gateway at all — `sandbox create` refuses with
*"docker sandboxes require launch-scoped gateway authentication"* (measured
2026-10-24, `docs/implementation-notes/2026-10-21-openshell-spike.md`), so the
gateway needs its authentication material before any of this is reachable. And
`openshell policy lint` refuses an authored `version: 2` outright, so lint each
file before creating anything. The emitted files carry `version: 1`, which is
correct — that field versions the POLICY DOCUMENT, not the gateway config and
not the revision counter; see "Two of those three items were wrong" below for
the three `version` fields this has been conflated across before.

**The probe needs credentials only to make the SDK dial.** Invalid static values
are enough: the dial happens before the service refuses them, and an
`InvalidClientTokenId` answer means the connection was ALLOWED. Generate them in
the shell — never commit a credential-shaped string, which
`deploy/collector/smoke.sh` carries the scar of.

#### The discriminator, fixed before the run

Expect, on the control:

```
NET:OPEN [INFO] ALLOWED /usr/lib/postgresql/15/bin/postgres -> sts.eu-west-1.amazonaws.com:443 [policy:aws_cloud_api]
```

| run | expected on the probe host | expected on the other 134 |
|---|---|---|
| `control` | `ALLOWED` | `ALLOWED` as reached |
| `no-binaries` | `DENIED` | `DENIED` |
| `drop-endpoint` | `DENIED` | `ALLOWED` as reached |

Any other pattern is the result, not a failed run. In particular `control`
denying means the allowlist does not work and #6157's box stays open.

#### Three traps, all of them already paid for once

**The query's exit status is not the verdict.** With invalid credentials the
query fails in all three runs, identically. Only the gateway's own log line
separates "the supervisor refused this" from "the supervisor let it out and AWS
refused it" — the same shape as the 405 that nearly inverted 0.1b above.

**Policy events are INFO.** `openshell logs --level warn` hides exactly the
lines that answer this.

**The two vocabularies are not interchangeable.** `--out` writes
`*.wire.json` (the proto's names, `NETWORK_ENFORCEMENT_MODE_ENFORCE`, what the
product sends over gRPC) and `*.authored.yaml` (`filesystem_policy`, `enforce`,
what the CLI reads). Pasting the wire form into the CLI tests a policy whose
filesystem block it does not recognise, and an unrecognised field is dropped
silently — which is how #6157 happened.

#### What a pass licenses

That the gateway grants the product's own allowlist, and that both the endpoint
list and the binary list are operative terms. It says nothing about whether a
real collection SUCCEEDS — that needs an AWS principal (#5542) — and nothing
about `enforcement` beyond what 0.1b already measured above.

## Inbound authentication

**Since v0.1.6 it refuses to start without any**, which is the hardening this
section used to have to argue for: OIDC, mTLS user or operator authentication,
or gateway JWTs. `gateway.toml`'s `gateway_jwt` table is what satisfies it here.

Upstream documents an escape hatch, `allow_unauthenticated_users = true` under
`[openshell.gateway.auth]`, for "trusted local development only". It must never
appear in this deployment's config, and a guard asserts that — on a host whose
Docker socket is root-equivalent, it would turn the refusal back into the 0.1.5
behaviour, which was to start anyway and warn:

```
WARN Neither mTLS user auth nor OIDC nor sandbox JWT auth is configured
     — the gateway has no authentication mechanism
```

That warning disappearing is how you know the configuration took effect. Set in
`/etc/openshell/env`, which is not in this repository:

```
OPENSHELL_BIND_ADDRESS=0.0.0.0             # NOT the private address — see below
OPENSHELL_SERVER_PORT=17670
OPENSHELL_HEALTH_PORT=8081
OPENSHELL_METRICS_PORT=9091
OPENSHELL_TLS_CERT=/etc/openshell/pki/server/tls.crt
OPENSHELL_TLS_KEY=/etc/openshell/pki/server/tls.key
OPENSHELL_TLS_CLIENT_CA=/etc/openshell/pki/ca.crt
OPENSHELL_OIDC_JWKS_TTL=3600                # the renewal interval
# OPENSHELL_OIDC_ISSUER=<issuer URL>        # validates `authorization: Bearer`
# OPENSHELL_OIDC_AUDIENCE=<our client id>   # NOT the default `openshell-cli`
```

### `OPENSHELL_BIND_ADDRESS` MUST ADMIT LOOPBACK — #6080

This line said `<private address>` until 2026-12-04, and that instruction is why
no sandbox on this gateway ever ran. It is worth the space because the failure
is invisible from every surface an operator would check.

**The supervisor dials loopback.** A sandbox's supervisor container runs on the
HOST network and is handed, by the gateway itself:

```
OPENSHELL_ENDPOINT=https://127.0.0.1:17670
extrahosts: [host.openshell.internal:127.0.0.1, host.docker.internal:127.0.0.1]
```

Bind to the private address alone and loopback is not listening, so the
supervisor cannot fetch its startup configuration. It retries five times and the
sandbox dies `ControlSupervisorStartFailed`, with `log push connect failed:
failed to connect to OpenShell server` in the tail. Measured 2026-12-03:

```
127.0.0.1:17670    REFUSED   <- what the supervisor dials
<private>:17670    OPEN      <- where a bound-to-private gateway listens
```

`0.0.0.0` serves both: loopback for the supervisor, the private address for the
app VM. With it set, a sandbox runs its workload on both 0.1.6 and 0.1.10.

**Why this is not a widening.** Ingress to this VM is closed by the VPC, not by
the bind address: `deny-openshell-gateway-ingress` (priority 100) denies all
ingress to the `openshell-gateway` tag, and `allow-openshell-gateway-from-app`
(priority 90) admits only the app VM on 17670/8081/9091, plus IAP on 22. mTLS
client-certificate verification is required on every connection regardless. The
gateway's own server certificate already carries SANs for `127.0.0.1` and
`localhost`, which is the upstream expectation this instruction contradicted.

**Why nobody noticed for a month.** Three things each look like success:

- The gateway reports `{"status":"healthy"}` and `openshell status` says
  Connected — the control plane is fine; only the sandbox data path is broken.
- `sandbox create` prints `Created sandbox`, `Sandbox allocated` and `Container
  created` BEFORE the supervisor fails, so the first three lines of a broken run
  are identical to a working one.
- A plain container CAN reach the private address, which reads as "the network
  is fine, so this must be an upstream bug". Upstream #4683 is that same
  conclusion reached on macOS. It is the most misleading probe available here:
  it says nothing about loopback.

Do not set this back to a single address to "narrow" it. The narrowing is the
firewall's job and it already does it; this value only decides whether the
gateway's own sandboxes can talk to it.

**This list was four variables until the VM existed, and three of the missing
ones are fatal.** Without them the 0.1.6 gateway exits immediately:

```
× --tls-cert is required when TLS is enabled (use --disable-tls to skip)
```

`--disable-tls` is the wrong way out: nothing terminates TLS in front of this
VM, so plaintext would put a root-equivalent Docker socket behind an
unauthenticated VPC port.

**The OIDC pair is commented out, and that is deliberate.** It needs an
identity-provider client (client-credentials grant) that does not exist yet.
What satisfies 0.1.6's refusal to start unauthenticated is mTLS instead:
`--enable-mtls-auth` is documented to default ON "when client certificate
verification is configured and no OIDC issuer is present", which is exactly
this host. Writing an invented issuer here would produce a gateway that starts
and validates nothing.

**If that pair were ever set**, the bearer path works like this: a client obtains
a token by the OAuth2 **client-credentials** grant and sends it as a bearer token;
the gateway validates it against the issuer's JWKS and refreshes that key set on
the TTL above. Renewal would then be a property of the grant and the TTL rather
than of a long-lived secret on the app VM — which is the argument for setting it
up when an identity provider exists.

It is NOT how this deployment authenticates today. The paragraph above says the
OIDC pair is commented out and the client does not exist; this one describes the
mechanism it would enable, in case somebody reads the two in isolation and
concludes a bearer path is live. It is not, and `src/lib/agentic/openshell/
grpc-transport.ts` says the same from the client side: no token can be minted, so
mTLS — authorised by ROLE, with scopes unenforced — is the only live path.

That matters beyond documentation. The proto annotates provider RPCs with scopes
(`provider:write` for `CreateProvider` and `DeleteProvider`), and on a bearer path
those could be granted. With no bearer path live, they cannot: an `OU=operator`
certificate is the only way to reach them, and that certificate is deliberately
absent. So provisioning a gateway provider is a CERTIFICATE decision, not a
scope-grant one (#5476).

`OPENSHELL_ENABLE_OPERATOR_AUTH=false` is set explicitly, though it is also the
default, so that the default moving does not change this deployment. Operator
access is gateway-wide mTLS with `OU=operator`; that certificate is deliberately
absent from both VMs and is presented out of band by a person.

## Preconditions before enabling

```
[ ] A VM exists, with Docker from Docker's apt repository — NOT snap.
[ ] Linux 6.2+ with Landlock. Under hard_requirement the gateway REFUSES to
    start without it, which is the behaviour to want rather than work around.
[ ] openshell-gateway 0.1.10 at /usr/local/bin, checksum chain checked.
[ ] /etc/openshell/pki/jwt/signing.pem exists, root-owned, mode 0400.
    The unit ASSERTS this and FAILS without it — it does not skip.
[ ] /etc/openshell/env written with the eight variables above.
[ ] /etc/openshell/pki/server/tls.{crt,key} and ca.crt exist; the gateway
    REFUSES to start without --tls-cert and --tls-key.
[ ] Egress policy denies events.telemetry.data.nvidia.com.
[ ] `openshell-gateway --version` prints 0.1.10 on the VM.
[ ] openshell-idle-shutdown.timer enabled — it is the cost control, not a
    convenience. See the cost section below.
[ ] `npm run openshell:digest -- --check` passes, and the app's environment
    carries SANDBOX_RUNTIME_CONFIG_DIGEST from config-digest.txt plus
    SANDBOX_RUNTIME_APPLIED_AT stamped at apply time.
[ ] SANDBOX_RUNTIME_HEALTH_URL points at the gateway's health port, or is
    absent — absent means "not probed", which the admin page reports
    differently from "did not answer".
[ ] SANDBOX_RUNTIME_GATEWAY_{PROJECT,ZONE,INSTANCE} all set, or all absent.
    All three present means a scan may start the VM (#4562); any one missing
    and the start is skipped, which is the right behaviour for a gateway
    somebody else runs.
```

### What to put in `/opt/inflect/.env.prod` — #4564

The admin page's subject is "what did this deploy declare", and it declares
nothing until these reach the app. They go in `/opt/inflect/.env.prod` on the
app VM, which `docker-compose.prod.yml` hands to the container through
`env_file:` — so **no compose or apply.sh change is involved**, and nothing has
to be interpolated.

```
SANDBOX_RUNTIME_CONFIG_DIGEST=sha256:…      # copy from config-digest.txt
SANDBOX_RUNTIME_APPLIED_AT=2026-10-30T06:39:54Z
SANDBOX_RUNTIME_CHANNELS=ocsf-file
SANDBOX_RUNTIME_HEALTH_URL=http://10.132.0.28:8081
SANDBOX_RUNTIME_GATEWAY_PROJECT=hazel-design-419410
SANDBOX_RUNTIME_GATEWAY_ZONE=europe-west1-b
SANDBOX_RUNTIME_GATEWAY_INSTANCE=openshell-gateway
SANDBOX_RUNTIME_GATEWAY_ENDPOINT=10.132.0.28:17670
SANDBOX_RUNTIME_CA_CERT_PATH=/etc/inflect/openshell/ca.crt
SANDBOX_RUNTIME_CLIENT_CERT_PATH=/etc/inflect/openshell/tls.crt
SANDBOX_RUNTIME_CLIENT_KEY_PATH=/etc/inflect/openshell/tls.key
```

**All eleven are optional and absence is a working state**, not a broken one. With
no digest the page reports `not-configured` for every row, which is true of a
deploy that declared nothing.

#### The last four are the CLIENT IDENTITY — #4561

`SANDBOX_RUNTIME_GATEWAY_ENDPOINT` is `host:port`, **not** a URL: the gateway's
client-facing service is gRPC on **17670** over the VPC, a different port and a
different protocol from `SANDBOX_RUNTIME_HEALTH_URL`'s unauthenticated health
port. One variable cannot serve both.

The three PEM entries are **paths, not contents**. Owner decision 2026-10-30:
the client key reaches the app VM as a **root-owned `0400` file delivered out of
band** — chosen over a PEM in this env file, which would make the key
process-wide and visible to anything that dumps the environment or ships a
crash report. So this file names a path and never a secret, and stays safe to
read.

All four are needed together. A partial identity cannot authenticate, so any one
missing means no transport is constructed and every collection answers
`SANDBOX_UNREACHABLE` — the refusing default, which the ladder reports as ERROR.

**Getting the material onto the app VM.** THE PRIVATE KEY IS BORN ON THE APP VM
AND NEVER LEAVES IT (owner decision: mint via CSR). Only the CSR and the
certificates move. An earlier version of this block generated the key on the
GATEWAY and copied `client.key` across, which is the opposite of that decision
and puts a private key on the wire and in two filesystems; the sequence below is
what was actually executed on 2026-12-09.

```
# ── 1. APP VM ── the key is created here and stays here
install -d -m 0755 /etc/inflect/openshell
openssl genrsa -out /etc/inflect/openshell/tls.key 2048
chmod 0400 /etc/inflect/openshell/tls.key
openssl req -new -key /etc/inflect/openshell/tls.key -out /tmp/client.csr \
    -subj "/CN=openshell-client/OU=openshell-user"

# ── 2. move ONLY /tmp/client.csr to the gateway VM ──

# ── 3. GATEWAY VM ── sign with the CA that exists only there
printf 'extendedKeyUsage=clientAuth\n' > /tmp/ext.cnf
openssl x509 -req -in /tmp/client.csr \
    -CA /etc/openshell/pki/ca.crt -CAkey /etc/openshell/pki/ca.key -CAcreateserial \
    -out /tmp/client.crt -days 365 -extfile /tmp/ext.cnf

# ── 4. move client.crt and the CA's ca.crt back to the app VM ──

# ── 5. APP VM ── install, and remove the temporary copies on both machines
install -o root -g root -m 0444 /tmp/client.crt /etc/inflect/openshell/tls.crt
install -o root -g root -m 0444 /tmp/ca.crt     /etc/inflect/openshell/ca.crt

# ── 6. APP VM ── hand the KEY to the container's group, and nobody else
chgrp 65533 /etc/inflect/openshell/tls.key
chmod 0440  /etc/inflect/openshell/tls.key
```

`-extfile /tmp/ext.cnf` rather than `<(printf …)`: process substitution is a
bash feature, and this runs through `sh` on the VM often enough that the
redirect silently produces a certificate with no extendedKeyUsage.

**Verify before trusting it** — a certificate and a key that are not a pair fail
only at the first handshake, as an unreachable gateway:

```
openssl x509 -in /etc/inflect/openshell/tls.crt -noout -subject -issuer -enddate -ext extendedKeyUsage
openssl x509 -noout -modulus -in /etc/inflect/openshell/tls.crt | sha256sum
openssl rsa  -noout -modulus -in /etc/inflect/openshell/tls.key | sha256sum   # must match
openssl verify -CAfile /etc/inflect/openshell/ca.crt /etc/inflect/openshell/tls.crt
```

`OU=openshell-user` is load-bearing: the gateway authorises an mTLS identity by
ROLE, and that OU is what `whoami` reports as `Roles: openshell-user` —
measured. `OU=operator` would be a different and wider identity, and the
operator certificate is deliberately absent from both VMs.

#### Three paths in `.env.prod` are not an identity the code can OPEN — #6196

`gatewayTransportIsConfigured()` asks whether the three `*_PATH` variables are
SET. It cannot ask whether the files are readable, because at that point nothing
has opened them: the first `open()` is inside `grpcSandboxTransport`, on the
first real collection. So the variables and the files are two separate steps,
and getting the first without the second looks exactly like success.

**It happened, and this is what it looked like.** On 2026-12-09, with all eleven
variables in `.env.prod` and the three files installed by the block above:

| measured | answer |
| --- | --- |
| `SANDBOX_` variables visible in `app` | 11 |
| `SANDBOX_` variables visible in `worker` | 11 |
| `ca.crt` / `tls.crt` / `tls.key` on the host | present, 0444 / 0444 / 0400 root |
| the same three inside `app` and `worker` | **NOT-VISIBLE** |
| `/etc/inflect/openshell` in `docker-compose.prod.yml` | named **0 times** |

Nothing was red. The admin page reported a configured declaration, because the
declaration IS what it reports; the first collection would have died in the
transport constructor.

Two things fix it, and both are now in the repository:

**The mount.** `deploy/docker-compose.prod.yml` mounts
`/etc/inflect/openshell:/etc/inflect/openshell:ro` into **`worker` and no other
service**. The container path equals the host path, so the paths in `.env.prod`
resolve identically on both sides of the boundary — do not mount it elsewhere.
The worker is where a collection runs: `runAwsPostureCollection` and the cloud
posture providers are reached from `src/app-layer/jobs/*-posture-collect*` and
from no route or page. `app` and `a2a-grpc` serve HTTP and need none of this —
`app`'s sandbox-runtime page reads the declaration from its own environment and
probes `SANDBOX_RUNTIME_HEALTH_URL` over plain HTTP — and a client private key
does not belong in a container answering the internet.

**The key's group.** The image's user is `nextjs` uid 1001, whose primary group
is `nogroup` **gid 65533** (measured inside both containers; the image is Alpine
based, where `nogroup` is 65533 and not 65534). A `0400 root:root` key is
visible through the mount and still unreadable, which is the same failure one
step later. So step 6 above makes the key `root:65533` mode `0440`: the
container reads it through its GROUP, and gid 65533 is UNASSIGNED on the app VM
with no account holding it, so no host user but root gains anything.

**Do not `chown` the key to uid 1001.** On this VM uid 1001 is the real local
account `user` — that would hand the client key to a human login. The group is
the seam precisely because nothing on the host holds it.

`tests/guards/worker-deployment.test.ts` holds both halves: the worker mounts it
read-only at the host path, and no other service mounts it at all. Its fourth
case pins the denominator — the services running the app image — so a fourth
one is a decision somebody makes rather than one the second assertion passes in
silence.

#### The last three are what lets a scan START the machine — 4.3 (#4562)

Owner decision 2026-10-30: **the caller starts the VM and waits for `readyz`.**
There is no start schedule and no Cloud Scheduler, because the 5 USD/month cap
is a runtime budget of about 45 hours and a day with no scan must cost nothing.

All three must be present for a start to be attempted; any one missing and the
step is skipped entirely. That is not a degraded mode — it is what a deploy
pointing at a gateway somebody else started looks like, including a local one,
and attempting `instances start` against it would be wrong.

The accepted costs, stated so they are not a surprise:

- **~45 seconds of cold boot inside a scan's latency budget**, measured on this
  VM from `instances start` to `readyz` 200;
- a scan that starts the machine and then fails still burns the boot. The idle
  timer bounds that at 20 minutes of no activity.

A start that is attempted and does NOT reach `readyz` raises
`SANDBOX_UNREACHABLE` rather than proceeding to create a sandbox, because the
only thing that could do is fail more slowly having already spent the boot.

**None of these three is a secret** — a project, a zone and an instance name are
all visible to anybody with console access. The AUTHORITY to start the machine
is the service account's, which is why #4562 narrowed it to exactly
`compute.instances.get`, `compute.instances.start` and
`compute.zoneOperations.get` on that one instance.

#### `SANDBOX_RUNTIME_CHANNELS` is derived, not chosen

It lists the channels declared **on**, and for this deployment that is
`ocsf-file` alone — derived from the committed artefacts rather than decided
here:

| channel | why | from |
|---|---|---|
| `anonymous-telemetry` | OFF | `OPENSHELL_TELEMETRY_ENABLED=false` in the unit |
| `otlp-traces` | OFF | no active OTLP endpoint in either artefact |
| `ocsf-file` | **ON** | the `[openshell.gateway.ocsf_log]` table in `gateway.toml` |
| `ocsf-over-otlp` | OFF | no active `OPENSHELL_OTLP_OCSF_ENDPOINT` |

Get this wrong in the permissive direction and the page under-reports where data
can go, which is the one failure that makes it worse than no page. Note that
`parseDeclaredChannels` **refuses the whole list** on a name this build does not
know — a newer runtime or a typo both mean the enumeration is no longer
exhaustive, and an incomplete list of egress paths reads exactly like a complete
one.

#### An empty value means absent, and that took a schema change

Compose and shell defaults produce **empty strings**, not absent variables, and
`SANDBOX_RUNTIME_HEALTH_URL` was `z.string().url().optional()` — which accepts
`undefined` and rejects `''` with "Invalid URL". So an operator who left the line
in but blank would have failed env validation and the container would not have
started: a working state turned into an outage by a variable nobody set.
`src/env.ts` now coerces empty to absent for that one variable, verified against
`''`, whitespace, a real URL and a malformed one.

### The digest, and why the admin page shows provenance instead of state

Effective gateway configuration is **unobservable from outside the process**.
0.1a established there is no configuration read API: `config`, `configz`,
`version` and `/api/v1/config` all answer 404, and only `healthz` and `readyz`
exist. So the admin page cannot truthfully say

> Telemetry: off

and instead says what is true — what was **sent**, and what **answered**:

> declared, digest `sha256:b9dccbef…`, applied 2026-10-30T06:39Z — gateway
> reachable, reporting version 0.1.6

Two pieces make that possible.

**The digest is committed, not only computed at deploy.** A digest computed at
apply time is unfalsifiable: whatever was applied hashes to whatever it hashes
to, and nothing can disagree. `deploy/openshell/config-digest.txt` gives it
something to be wrong against — editing `gateway.toml` without re-running
`npm run openshell:digest -- --write` fails a guard in CI. That is what makes
the number on the page a claim rather than a decoration, and it gives 5.2
(#3972) a second anchor to compare: a digest that changes without a deploy is
drift by definition.

**`openshell-gateway config preflight` validates a configuration without
starting the service**, so the digest can be checked before it is ever applied.
Measured on 0.1.6, all four arms:

```
valid config                        exit 0, silent
compute_driver = "not-a-driver"     exit 1, category=malformed
malformed TOML                      exit 1
allow_unauthenticated_users = true  exit 0   <-- NOT caught
```

That last arm matters: **preflight validates the SHAPE of a configuration, not
whether its choices are ones we permit.** It is not a substitute for the
assertion in `sandbox-runtime-channels-match-the-runtime` that forbids the
escape hatch. The digest script runs preflight where the binary exists and
skips it **with a message** where it does not — CI has no gateway binary, and a
silent skip would let the check pass while reporting nothing.

**The reachability probe reads `/readyz`, not `/healthz`.** Measured: only one
of them carries a version.

```
GET /readyz   200  {"status":"healthy","version":"0.1.6","checks":{...}}
GET /healthz  200  (empty body)
GET /livez    404
GET /version  404
```

A probe pointed at `/healthz` would establish reachability and report no
version — indistinguishable from an unreachable gateway. And the version comes
from that body or from nowhere: never from the pin, the digest or an env var,
because a version this product already knows is not an observation.

**Unreachable is the normal case.** The VM is stopped most of the time by
design — the cap is a runtime budget — so the page will usually say "did not
answer", and that is the honest reading rather than an alarm.

## The harness scanner's client certificate — owner decision 2026-12-18

The harness scanner (scanent, deployed by
`deploy/docker-compose.harness-scanner.yml`) reads this gateway from scanent
0.30.0 on: `ListSandboxes`, `GetSandbox` and `GetSandboxPolicyStatus`,
declared in its request list and hashed into the manifest of every scan
(`ListSandboxProviders` and `GetProviderProfile` too, but only with
`readProviders`, which Inflect leaves off). It needs an identity the gateway
accepts, and **the gateway has no read-only one to give**:

- the OIDC path, where a token scoped to `sandbox:read` could bind, is not
  configured — no identity-provider client exists (see "Inbound
  authentication");
- an mTLS identity is authorised by ROLE, with no scopes (`whoami` → `Roles:
  openshell-user`, `Scopes:` empty — measured), and `openshell-user` can
  create, execute in and delete sandboxes.

The owner chose a client certificate for the scanner over standing up OIDC for
the pilot. **That certificate can write.** What keeps the scanner to reads is
its own declared request list and the manifest hash, not the gateway. The DPIA
records the residual as R-OS2 (`docs/agentic-harness-scanner-dpia.md`).

**When it reads: test runs only** (owner decision 2026-12-18). The source is in
`config.openshell.json`, read by the `Scanner VM` workflow's
`openshell-dry-run` action and by nothing else; the schedule's configuration
does not name it. This VM is TERMINATED most of the time and the scanner holds
no cloud credential to start it, and when it is up and idle it has no
sandboxes, because each collection deletes its own
(`sandboxed-collector-exec.ts`). A scheduled read would see UNREACHABLE or an
empty list, and an unreachable source marks the whole scan incomplete.
Putting the source in the schedule is a new owner decision.

### What it is

| | |
|---|---|
| Subject | `CN=inflect-harness-scanner/OU=openshell-user` |
| Key | EC P-256, as this CA's own keys are; created on the app VM and never leaves it |
| Lifetime | 90 days |
| Host directory | `/etc/inflect/harness-scanner/openshell/` — `ca.crt`, `tls.crt`, `tls.key` |
| Key file | owned by uid 65532, the scanner's, mode `0400` |
| Mounted into | `harness-scanner` only, read-only, at the same path |

- **Its own certificate, not the worker's.** The worker's identity directory is
  the worker's alone — `tests/guards/worker-deployment.test.ts` holds that no
  other service mounts `/etc/inflect/openshell` — and a separate certificate can
  expire without taking the collectors down with it.
- **Its own CN, measured by scanent.** `regenerate-pki.sh` says the gateway
  authorises on the CN and OU together. scanent's CI ran upstream's v0.1.10
  gateway binary with a certificate carrying `CN=scanent-ci-scanner,
  OU=openshell-user`, and it was admitted: the role comes from the OU. So the
  gateway's log can tell the scanner from the worker by subject. The first
  `openshell-dry-run` is the check on this gateway.
- **The key belongs to the scanner's uid, mode 0400.** scanent opens the key
  only when no one but its owner can read it, and refuses a symbolic link, so
  the worker's group seam (`root:65533`, `0440`) is refused here. The scanner
  runs as uid 65532 rather than the image's 1000 for this reason: on a GCE host
  1000 is the kind of number a login account is given (uid 1001 on the app VM
  is the account `user`), and the owner of the key file can read it. `configure`
  refuses to continue if an account or a group on the app VM holds 65532.
- **90 days, because there is no revocation.** Retiring this certificate early
  means regenerating the CA, which invalidates the worker's certificate too (see
  "What regenerating costs"). Expiry is the only way to retire one certificate
  alone, so its window is kept short. An expired certificate fails closed: the
  source reads AUTH_FAILED, and `openshell-dry-run` refuses before the scan.
- **A file, not an environment secret**, for the reason the worker's key is one
  (owner decision 2026-10-30): an environment variable is process-wide and
  visible to anything that dumps the environment or ships a crash report.

### Issuing it

After the overlay that mounts it is configured on the app VM (the `Scanner
VM` workflow's `configure` makes the directory), and only when a test run is
about to use it. Both VMs must be up: start the gateway VM first and stop it
after step 4. The sequence is the worker's, with the scanner's paths and key
type:

```
# ── 1. APP VM ── the key is created here and stays here
D=/etc/inflect/harness-scanner/openshell
test -d "$D"                       # made by `configure`
getent passwd 65532; getent group 65532   # both must print nothing
umask 077
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$D/tls.key" -out /tmp/scanner.csr \
    -subj "/CN=inflect-harness-scanner/OU=openshell-user"
chown 65532:65532 "$D/tls.key"
chmod 0400 "$D/tls.key"

# ── 2. move ONLY /tmp/scanner.csr to the gateway VM ──

# ── 3. GATEWAY VM ── sign with the CA that exists only there
printf 'extendedKeyUsage=clientAuth\n' > /tmp/ext.cnf
openssl x509 -req -in /tmp/scanner.csr \
    -CA /etc/openshell/pki/ca.crt -CAkey /etc/openshell/pki/ca.key -CAcreateserial \
    -out /tmp/scanner.crt -days 90 -sha256 -extfile /tmp/ext.cnf

# ── 4. move scanner.crt and the CA's ca.crt back to the app VM ──

# ── 5. APP VM ── install, and remove the temporary copies on both machines
install -o root -g root -m 0444 /tmp/scanner.crt "$D/tls.crt"
install -o root -g root -m 0444 /tmp/ca.crt      "$D/ca.crt"
```

The CSR and the certificate are public; only the key is secret, and it is
written once, on the app VM, into its final place.

**Verify before trusting it.** The `Scanner VM` workflow's `preflight` checks
it without printing it: the three files, the key's owner and mode, the
certificate's subject and expiry, that the certificate and the key are a pair,
and that `ca.crt` signed it. `openshell-dry-run` asks the same before every
scan and refuses when any of it fails. Record the expiry date where the next
person to issue one will see it.

### What else this needed, and where it is

- **scanent's egress proxy tunnelled to port 443 only.** scanent 0.30.0 admits
  `host:port` on `EGRESS_ALLOW`, one port for that one host. The overlay names
  the gateway by its internal DNS name, `openshell-gateway.europe-west1-b.c.hazel-design-419410.internal`,
  on 17670: the proxy refuses an IP literal.
- **Its address is private.** `EGRESS_PRIVATE_CIDR_ALLOWLIST` on
  `harness-egress` is `10.132.0.28/32`, and the source names the same /32. The
  scanner checks the gateway's certificate against `openshell-gateway`, which
  the server certificate carries (`servername`); the DNS name it dials is not
  one of its names.
- **The mount** —
  `/etc/inflect/harness-scanner/openshell:/etc/inflect/harness-scanner/openshell:ro`
  on `harness-scanner`, and not on `harness-egress`.
- **The firewall already admits it.** `allow-openshell-gateway-from-app`
  admits the app VM on 17670, and the proxy's connection leaves the app VM
  from that VM's address.

## Provisioning a posture collector's credential provider — #5476

Sandboxed cloud-posture collection runs powerpipe in a sandbox and reads its
credential from an **attached gateway provider and from nothing else** (the exec
passes no environment, deliberately: an env var is readable by the third-party
binary being confined, and it lands in a core dump and in `/proc/<pid>/environ`).

**One provider per `(tenant, connection)`, and the operator creates each one.**
Writing a provider's credential needs gateway-wide mTLS with `OU=operator`, and
that certificate is absent from both VMs on purpose — see "Inbound
authentication" above. The app's identity is `CN=openshell-client,
OU=openshell-user`, which reaches `AttachSandboxProvider`, `ExecSandbox` and
`GetSandboxProviderStatus` and none of the operator surface. So the division is
fixed by the certificates rather than by convention: **the operator provisions,
the product attaches.**

Until a connection's provider exists, its collection refuses by name
(`SANDBOX_PROVIDER_NOT_TENANT_SCOPED`, #5251/#5475) rather than attaching
somebody else's credential. That refusal is the designed state, not a fault.

### The steps

1. **Read the expected names.** Dispatch the `VM check` workflow with
   `posture-provider-names`. It prints one row per posture connection:

   ```
   | connection | enabled | expected provider |
   | --- | --- | --- |
   | clz1… | t | inflect-posture-<32 hex> |
   ```

   The names are derived from `(tenantId, connectionId)` and never move, so this
   list is stable: a connection provisioned once stays provisioned. No tenant
   identifier is printed — the run log is public.

2. **Create each provider**, from the machine that holds the operator
   certificate, with that connection's own cloud credential and a refresh
   strategy. The credential never crosses the product's interface; it is
   configured here exactly as the signing key is.

3. **Turn the platform switch on** (`SANDBOX_EXECUTION_ENABLED=1`). With the
   switch off, `collectorExecForDeploy()` returns `null` and collection stays on
   the on-host path unchanged.

### Reading a refusal

| reported failure | what it means | what to do |
| --- | --- | --- |
| `SANDBOX_PROVIDER_NOT_TENANT_SCOPED` | no provider name for this connection | step 1, then step 2 |
| `SANDBOX_PROVIDER_NOT_READY` | the provider exists; the gateway says its credential is not installed | read the state in the message — a withheld or failed credential is step 2 again, `PENDING` is propagation |
| `SANDBOX_UNREACHABLE` | the gateway did not answer | the VM is stopped most of the time by design; check it is up |

The middle row is the one worth knowing about: an attach is a **persisted
intent**, not an installed credential, so the collector waits for the gateway's
own readiness observation before it runs anything (#5739). A credential problem
therefore reports as a credential problem rather than as an outage.

### When a provider is out of date, or orphaned — #5476

The product cannot write a provider, so it cannot keep one current either. The
two ways that matters are reported differently, and deliberately:

**A rotated credential raises a finding.** Changing a posture connection's
credential in the product leaves the gateway holding the previous one, under the
same name, so every later scan benchmarks an account the tenant no longer has on
record. That raises one MEDIUM finding against the connection, assigned to its
accountable owner, naming the provider to re-provision.

**Nothing closes that finding automatically, and that is a decision** (owner,
2026-11-16). The readiness observation says `credentials_installed`, never WHICH
credential, so there is no evidence the product could close on — a close on the
next successful scan would close on the old credential working perfectly well.
Re-provision, then close it by hand. One open finding per connection: a second
rotation while it is open adds nothing, because the fact is the same fact.

**An orphaned provider is found by DIFFING, not by a finding.** When a connection
is deleted, or its tenant purged, a finding would go with it — there is nobody
left to read it. Instead, dispatch `posture-provider-names`: it lists the expected
provider for every posture connection that exists. **A provider on the gateway
that is not in that output belongs to no connection and can be removed.** That is
the only direction that works, because the list is derived from live rows and an
orphan is by definition absent from it.

### Adding a posture provider kind

A fourth cloud posture provider widens `POSTURE_CONNECTION_PROVIDERS` in
`src/app-layer/integrations/cloud-posture/provider-name.ts`, which is what the
`posture-provider-names` check reads. A kind added without it gets a name nobody
was told to provision, and every one of its scans refuses — so the test over that
list is an exact equality rather than a floor.

## The VM, and the 5 USD/month cap it runs under

Provisioned 2026-10-29 on the owner's instruction, with a hard **5 USD/month**
cap, raised to **25 USD/month** for agent code execution (D-CX-4, Step 6; see
the budget control below). It is an owner cost decision, and the cap is the binding constraint on
every shape choice below.

```
openshell-gateway   europe-west1-b   e2-standard-2 (2 vCPU / 8 GiB)
                    20 GB pd-balanced boot disk
                    10.132.0.28 internal, ephemeral external IP
                    no service account, no scopes
                    Shielded VM: secure boot + vTPM + integrity monitoring
```

### Why this shape

The project has **two** commitments, both 36-month GENERAL\_PURPOSE\_E2 in
europe-west1: `agrent-inflect-e2-3yr` (`VCPU;MEMORY = 4;32768`, to 2029-09-21)
and `inflect-compliance-e2-3yr-add` (`2;16384`, 2026-12-19 to 2029-12-19, bought
when `inflect-compliance` moved to `e2-highmem-4`). A commitment is **regional
and aggregated across the family**, not per-VM. `agrent` (`e2-highmem-2`) and
`inflect-compliance` (`e2-highmem-4`) together consume them **exactly**, so this
third VM bills entirely on-demand. The last time one of these VMs was resized beyond the
commitment it billed about EUR 64 per month and was reverted the same day.

RAM and CPU come from a measurement, not a guess. On the lab VM a 0.1.6 gateway
with **six containers** — three sandboxes and three supervisors — used **946 MiB
of RAM and 3.5 GB of disk**, with both driver images totalling 316 MB. 8 GiB
therefore leaves roughly 8x headroom for a Powerpipe collector running inside a
sandbox, and 20 GB leaves room for the steampipe plugins.

`pd-balanced` rather than `pd-standard` costs 1.20 USD/month more and is still
the right call: `pd-standard` scales IOPS with size, so a 20 GB standard disk
gets about **15 read IOPS**, which would make booting and pulling images
painfully slow on a VM whose whole purpose is to be started for half an hour.

### The cap is a RUNTIME BUDGET, and that is the useful way to state it

Rates are the real europe-west1 on-demand SKUs, read from the Cloud Billing
Catalog API rather than remembered. The USD figures were cross-checked against
three independently fetched USD SKUs, which agreed with the EUR set on a single
ratio to nine decimal places.

| | rate | billed | per month |
|---|---|---|---|
| 2 x E2 vCPU | $0.023993370 /vCPU-h | while running | |
| 8 x E2 RAM | $0.003216090 /GiB-h | while running | |
| ⇒ e2-standard-2 | **$0.07371546 /h** | while running | $1.11 at 30 min/day |
| 20 GB pd-balanced | $0.100 /GiB-month | **always** | **$2.00** |
| ephemeral external IP | $0.005 /h | while running | $0.08 |
| internet egress | ~$0.12 /GiB | per scan | ~$0.02 |
| **projected** | | | **≈ $3.21** |

The disk is the only always-on charge, so:

```
  $5.00 cap - $2.00 disk - $0.02 egress = $2.98 for runtime
  $2.98 / ($0.07371546 + $0.005) per hour  =  about 38 HOURS PER MONTH
```

**38 hours a month, i.e. 1.25 h/day.** A 30-minute nightly scan uses 39% of it.
A VM left running for a whole month would use 730 hours and cost about 54 USD —
**17x the cap** — which is the number that decides everything else here.

### Three controls, because an estimate is not a control

The projection above rests entirely on the VM not being left running, and
"somebody remembers to stop it" is not a mechanism.

1. **`openshell-idle-shutdown.timer`** — in this directory, and it is the real
   control. Every five minutes it asks whether
   `openshell_server_supervisor_sessions` is zero **and**
   `openshell_server_grpc_requests_total` is unchanged; four consecutive idle
   checks shut the VM down. Two signals, not one: the gauge reads zero in the
   gap between one sandbox being deleted and the next created, so the gauge
   alone would shoot a multi-benchmark scan in the back. A **failed scrape is
   not idle** — unknown state resets the counter, so a broken metrics endpoint
   errs towards staying up and being visible in the budget rather than shutting
   down exactly when something is wrong.
2. **A daily stop schedule** — resource policy `openshell-gateway-nightly-stop`,
   05:00 Europe/Sofia. Deliberately **stop-only, with no start schedule**: the
   VM costs nothing on a day with no scan, and starting it is the caller's act.
   This is the backstop for the case where the idle timer itself is broken.
3. **A budget** — `OpenShell gateway VM - 5 USD cap (#3924)`, 5 USD/month with
   alerts at 50/80/100/120%, scoped to the label `component=openshell-gateway`.
   **Raised to 25 USD/month for agent code execution** (owner decision D-CX-4,
   `docs/agent-code-execution-design.md`, Step 6, 2026-12-20): about 300 hours
   of runtime a month after the disk. Raised on 2026-12-21, after Step 6 and
   Step H had merged, and renamed `OpenShell gateway VM - 25 USD cap (D-CX-4)`;
   the 50/80/100/120% thresholds and the label scope are unchanged. Every other
   figure in this section is the 5 USD arithmetic it was provisioned under.
   **The boot disk had to be labelled separately**: a disk does not inherit its
   instance's labels, so the budget would have silently excluded the single
   largest always-on charge in the table above.
4. **An alert that the idle timer did not run** — owner decision 2026-10-30
   (#4571), declared at
   [`infra/alerts/policies/openshell-gateway-overrunning.json`](../../infra/alerts/policies/openshell-gateway-overrunning.json)
   and routed in `docs/incident-response.md`.

   **Deliberately NOT an uptime check.** This VM is `TERMINATED` almost always
   by design, so an uptime check would fire on the normal state — and an alert
   that fires constantly trains people to ignore the channel it fires on, which
   is worse than no alert. The condition is the opposite shape: GCP's own
   `compute.googleapis.com/instance/uptime_total` **only produces samples while
   the instance runs**, so a stopped machine is silent, and `> 7200s` fires only
   when the VM has been up far longer than the idle path allows. The longest
   legitimate idle-to-off run is ~32 minutes (10-minute boot grace + four
   five-minute strikes + ~2 minutes to stop), so 2 hours is roughly 4x headroom.

   It needs **no Ops Agent and no service account**, which matters because this
   VM has neither: `gcloud compute instances describe` returns no
   `serviceAccounts` key at all, so nothing running on it can write to Cloud
   Logging or Monitoring. The signal #4571 originally proposed — an absence of
   `logger -t openshell-idle-shutdown` entries — cannot work here for two
   independent reasons: there is no path for those entries to reach Cloud
   Logging, and absence is also the normal state, because a stopped VM logs
   nothing for days.

   Verified at creation rather than assumed: the deployed filter matches one
   real time series (uptime observed 60s–2267s), the same filter with a
   deliberately mistyped instance name matches **zero** series — so the name is
   load-bearing, not ignored — and 7200s would not have fired on any of the
   VM's real history, so it starts quiet.

   **What it is for, stated honestly:** control 2 already bounds a runaway to
   24 hours (~1.61 USD), so this is not an emergency signal. It exists because
   an unfixed timer recurs *nightly*, and three such nights is 4.82 USD of
   compute, which takes the 5 USD cap over once the disk is counted. The
   budget's own 50% threshold also catches it, roughly a day later and saying
   "cost" rather than "the timer did not run".

### The PKI is REGENERABLE, not backed up — owner decision 2026-10-30 (#4565)

The CA and the JWT signing key are generated **on** this VM and exist nowhere
else. That is deliberate — no private key should cross machines — and it means a
disk failure loses them. There is no snapshot and no snapshot schedule, by
decision rather than omission:

- they cost one run of `regenerate-pki.sh` to remake, so a backup buys little;
- a snapshot of a disk holding private keys is **itself a secret-bearing
  artifact** with its own access-control problem. It would trade one exposure
  for two.
- it would also sit outside the $5 cap's accounting, which is currently exact.

`deletionProtection` is **on**, which covers accidental loss — verified by
attempting the delete and being refused. `regenerate-pki.sh` covers the rest.

#### What regenerating costs

> **A new CA invalidates every client certificate it ever signed.**

The gateway authorises an inbound caller on
`CN=openshell-client/OU=openshell-user`, signed by this CA. Any copy distributed
to another host stops being accepted the moment the script runs. There is no
revocation and no grace period — the old CA is simply gone.

So regenerating is a **two-host operation** once a client certificate has been
distributed: re-issue and redeploy it in the same maintenance window, or the
app's transport fails closed against a gateway that no longer knows it.

**When the script was proved, nothing held a copy**, which is why it could be
tested by actually running it. Since 2026-12-09 the app VM holds the worker's
(#4561), and once it is issued the harness scanner's is a second ("The
harness scanner's client certificate" above), in its own directory. Regenerating
then means re-issuing both in the same window; a scanner certificate that is
not re-issued only stops `openshell-dry-run`, because the schedule does not
read the gateway.

#### The script was proved by running it, not by review

On the live VM, 2026-10-30:

```
without --force      exit 2, refused — a PKI is already present
with --force         layout IDENTICAL (modes and paths, 10 files)
                     ca.crt digest ec4cd3f8… -> bba0cabd…   (genuinely new)
                     chain verifies; client subject, server SAN, Ed25519,
                     kid 32 bytes and mode 0400 all as before
after restart        openshell-gateway active, readyz HTTP 200
```

The digest changing is the part that matters: it proves the run produced new
material rather than silently doing nothing. A script that reports success and
regenerates nothing is the failure mode worth guarding against here, because
the output looks identical either way.

It **refuses by default** and needs `--force`. A script that silently
regenerates over a working PKI is a footgun: the failure is invisible until an
inbound call is rejected, and by then the old CA is unrecoverable.

### The network posture, and why it opts out of the project defaults

The project's own defaults are too broad for this host. `default-allow-internal`
opens every TCP and UDP port to `10.128.0.0/9`, and `default-allow-ssh` opens
22 to the whole internet. This VM holds a Docker socket that is root-equivalent,
so it opts out of both with a deny-first rule:

```
 90  ALLOW  35.235.240.0/20  tcp:22                      (IAP TCP forwarding only)
 90  ALLOW  10.132.0.3/32    tcp:17670,8081,9091         (the app VM only)
100  DENY   0.0.0.0/0        all
```

Verified from GCP's own `get-effective-firewalls` view rather than from the rule
list, and then probed: 22, 17670 and 8081 are all unreachable from the internet
while IAP SSH and outbound egress still work.

**And outbound into the network is denied too**, since agent code execution
Step H (2026-12-21). This VM runs model-written programs, so a program that
escaped its sandbox must find nothing inside the VPC to reach:

```
100  DENY  EGRESS  10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10  all   (logged)
```

Replies to the app's inbound calls are stateful and unaffected, and the
internet stays open, so images still pull from `ghcr.io`. Probed with the rule
on, off and on again: the app VM's ports time out only with it on, `ghcr.io`
answers 301 throughout, and the data plane's DENY entries name the rule. The
record and the commands are in
[`infra/network/openshell-gateway-egress-internal-deny.md`](../../infra/network/openshell-gateway-egress-internal-deny.md).

**No service account, re-checked 2026-12-21:** `gcloud compute instances
describe` returns no `serviceAccounts` key at all, so nothing on the host can
obtain a Google token from the metadata server.

**The CA key is still on this host**, by owner decision D-CX-11 (2026-12-21):
moving it off is deferred until a purchased CA. The egress rule bounds what it
is worth to an escaped program: a certificate it mints is usable only from
somewhere that can reach port 17670, which only the app VM can.

### The external IP is EPHEMERAL, and that is a constraint on egress allowlisting

It changed from `34.156.44.196` to `35.241.231.207` across a single
stop/start — measured, not assumed. Two consequences:

- **Nothing may allowlist this VM by its outbound IP.** A posture API, a
  partner firewall or an upstream allowlist keyed on it breaks on the next
  start, and the schedule above means there is a start most days. A static IP
  would cost $0.0088/h *unattached*, which on a VM that is stopped 97% of the
  time is more than the compute.
- **The app must address the gateway by its INTERNAL IP**, `10.132.0.28`, which
  is stable across stop/start. That is what the firewall rule and the bind
  address both use.

### What is verified on this host, and what is not

Verified: the gateway comes up **from a cold boot with no intervention** —
`systemctl is-active` reports active and `readyz` answers 200 within about 45
seconds of `instances start`, which is what proves the StateDirectory/HOME pair
works at boot and not merely on a hand-driven `systemctl restart`. Then: the
idle timer took the VM down by itself end to end — fourth strike at 17:33:42,
`STOPPING` at 17:35:50, `TERMINATED` at 17:36:32, at which point compute, RAM
and the external IP all stop billing and only the disk continues. Also the
checksum chain end to end (the installed binary digests
`6451533e…` and `962d7d3a…` match the published sums, re-checked **on the VM**
after transfer); `openshell-gateway 0.1.6`; the service active with its
listeners bound to the private address; the Docker driver connected;
`readyz`/`healthz` 200; plaintext to 17670 refused; an **unauthenticated gRPC
call refused** (`whoami` → "missing authorization header"); the telemetry
endpoint sinkholed and unreachable; and `no_new_privs` working under apt Docker
where it fails under snap.

**Not yet verified on this host: that an authenticated caller is accepted.**
Stated plainly because the first probe for it had no discriminating power — a
bare `GET /` returned 404 with *and* without a client certificate, since 404 is
only "that is not a gRPC path". The CLI cannot close the gap either:
`openshell gateway add --local` reports that "mTLS certificates … were not
found. Expected them under the default gateway config directory. Start the
gateway package first so it provisions client TLS material" — that package is
the container distribution this deployment deliberately does not use, because
no gateway image exists for the pinned release. The caller that matters is the
app's own gRPC transport, so the positive control belongs with that wiring and
not with provisioning.

## Upgrades

Pre-1.0, **the SDK and the gateway move together.** Upgrading one alone is the
failure this release line makes easy: the version spaces are confusing on
purpose-adjacent grounds — releases run `0.1.x`, the published documentation
versions itself `v0.0.116`, and the container images stop at `0.0.91`. Three
numbering spaces, none of them the same.

### The checklist

Steps marked **[test]** fail in CI if skipped — `tests/guards/sandbox-runtime-channels-match-the-runtime.test.ts`
holds the pinned release as a constant and every recorded measurement against
it, so moving the pin reddens the build until each one is re-established (5.3,
#3973). The unmarked steps are still yours to do.

```
[ ]       STATE DATABASE COPIED ASIDE — do this FIRST, see below
[ ]       new binary at /usr/local/bin, checksum chain re-checked (4 links)
[ ]       `openshell-gateway --version` on the VM prints the new release
[ ]       driver digests RE-RESOLVED and recorded in gateway.toml
[ ] [test] every image reference in deploy/openshell/*.toml is digest-pinned
[ ]       the SDK bumped in the SAME change — pre-1.0 they move together
[ ] [test] no file claims a release newer than the pin (a half-done upgrade)
[ ] [test] every phase 0.1 fact re-verified against the new release
[ ]          0.1b above all: is `enforcement` unset still AUDIT mode?
[ ] [test] vendored skills re-pinned, VENDORED.md Tag matches the pin
[ ]       the NOTICE commit updated, and THE NEW SKILL TEXT READ before merging
[ ]       policy prover re-run: `npm run openshell:prove` with the new prover
          binary (three policies within the boundary, two planted ones refused)
[ ]       `npm run skills:evaluate` re-run — SEE BELOW, usually a no-op
[ ] [test] scanner contract tests re-run
```

### THE UPGRADE IS A ONE-WAY DOOR — copy the state database first

Measured 2026-12-03. A 0.1.10 gateway migrates its SQLite state on first start.
Reinstalling the previous binary afterwards does not start at all:

```
Error:  × execution error: migration error: migration 9 was previously applied
        but is missing in the resolved migrations
openshell-gateway.service: Failed with result 'exit-code'
```

So **"keep the old binary for rollback" is not a rollback plan.** The binary
reverts; the state does not. That is how the upgrade was staged here, and how
the finding surfaced — the rollback was attempted and the gateway would not come
back on the old release.

Before moving the binary:

```bash
sudo systemctl stop openshell-gateway
sudo cp -a /var/lib/openshell/.local/state/openshell/gateway/openshell.db \
           /var/lib/openshell/.local/state/openshell/gateway/openshell.db.pre-<release>
```

With that copy, a rollback is: stop, restore the binary, restore the `.db`,
start. Without it, the only route back is a fresh state database, which loses
every workspace and sandbox record the gateway held. On 2026-12-03 that cost
nothing because the gateway held one workspace and zero sandboxes; it will not
always be free.

`tests/guards/sandbox-runtime-channels-match-the-runtime.test.ts` holds this
step in the checklist above, so it cannot be dropped silently.

### Two of those three items were wrong, and the measurements are here

**The policy prover re-run cannot be done against a gateway policy.** Measured
on 2026-10-29 with the checksum-verified `openshell-prover 0.1.6`
(sha256 `dafef6f1…`):

```
$ openshell-prover check --boundary p.json p.json      # p.json = {"version":2}
openshell-prover: invalid candidate policy: invalid policy:
  unsupported policy version 2; expected version 1
```

**CORRECTED 2026-12-07 — this passage was wrong twice, and both errors
propagated.** It said the gateway's policy schema is version 2 and that the
gateway wants a sequence. Neither is true, and the vendored proto committed
beside this file says so.

**There are THREE different `version` fields here, and this passage conflated
two of them.**

| where | value | what it versions |
| --- | --- | --- |
| `gateway.toml` `[openshell] version` | 2 | the GATEWAY CONFIG file's schema |
| `SandboxPolicy.version` | 1 | the SANDBOX POLICY document's schema |
| `policy get` envelope `active_version` | 2 | a revision counter, incremented per push |

The prover rejects `{"version":2}` as a *policy* because a policy is version 1 —
not because the gateway's policy schema is 2. `gateway.toml`'s `version = 2` is
a different document entirely. `openshell policy lint` refuses an authored
`version: 2` outright, and `openshell policy get --full -o json` returns an
envelope at `active_version: 2` wrapping a policy whose own `version` is 1.

**And `network_policies` is a MAPPING on the gateway too**, not a sequence:

```protobuf
// vendor/openshell-proto/*/sandbox.proto, SandboxPolicy
map<string, NetworkPolicyRule> network_policies = 5;
```

That has been true since v0.1.6, in the proto vendored in the same commit as
this paragraph. `collectorSandboxPolicy` emits a sequence, which is OUR defect
(#6157) rather than the gateway's shape — and this paragraph is where the belief
that it was correct came from. The encoder drops an unrecognised field silently,
so nothing failed.

The prover genuinely does accept version 1 only, and a translation is genuinely
needed — but for SHAPE and field names, not for a version gap:

```
network_policies: type mismatch: expected mapping, found sequence
```

**This is long-standing, not a 0.1.6 regression** — the 0.1.5 prover rejects
version 2 with the identical message, so the two components have never agreed.

**The translation exists now**: `src/lib/agentic/openshell/prover-policy.ts`,
run by `npm run openshell:prove`. Since 2026-12-22 (#5331 item 1.3) it carries
each rule's executables too, which version 1 has a field for and the prover
decides on, and the run fails unless two planted policies, one with a second
executable and one with the removed Vertex AI host, answer `exceeds_boundary`.
What it cannot carry is `enforcement`, and the run says so every time.

The binary is not vendored. Fetch `openshell-prover-x86_64-unknown-linux-musl.tar.gz`
from the pinned release, check it against that release's
`openshell-prover-checksums-sha256.txt`, and name it in `OPENSHELL_PROVER`.

One asymmetry worth carrying forward: **the prover rejects unknown fields and
the gateway's parser does not.** The prover answers `unknown field
'process.allow_root' in authored policy`, while
`agent-sandbox-policy-review/SKILL.md` records — about the gateway — that "the
policy parser does not reject unknown keys… a field it does not recognise is
discarded without error". Both are true of their own component, which means
agreement between prover and gateway can never be assumed from either one
passing.

**`npm run skills:evaluate` does not need the owner's key, and usually has
nothing to do.** The key is on the production VM at `/opt/inflect/.env.prod`,
which is the same credential the Flue runtime's provider already uses. More to
the point, a record goes stale only when a skill's **evaluation set** changes —
`checkEvaluationRecord` fails on `MALFORMED`, `SET_MISMATCH`, an unknown,
duplicate or unanswered answer, or `BELOW_THRESHOLD`, and it does **not** hash
the instructions. All eleven skills carry a passing record today, so an upgrade
that changes no evaluation set needs no re-run; running one anyway spends
credits to rewrite eleven files and risks a record that scores worse. Re-run it
when a set changes, not when a release does.

**Why 0.1b is called out.** #3927 calls it "the most consequential fact in the
roadmap". An endpoint with `enforcement` unset runs in audit mode:
`NETWORK_ENFORCEMENT_MODE_UNSPECIFIED` is zero on the wire and documented as
"log violations and allow traffic", so an omitted field, a proxy-dropped field
and explicit audit are the same bytes — and all three allow the traffic the
policy appears to forbid. Every verdict the scanner and the skill derive from a
policy rests on that reading. A release that changed it, or renamed the enum so
our explicit value stopped matching, would invert what a policy means with
nothing visible in any diff.

That is why the re-verification is a test and not a line on a checklist: the
discovery has to happen in CI rather than in a client's estate.
