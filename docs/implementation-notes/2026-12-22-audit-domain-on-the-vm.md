# 2026-12-22 — audit.infleqt.io on the production VM (Infleqt Audit 5a, part 3 of 3)

## Design

Owner decision 180: `audit.infleqt.io` points at the existing VM and is
served by the same web server and app as Inflect Compliance. The owner adds
the DNS A record.

- **Caddy.** A third site block, `audit.infleqt.io { import app_site }`.
  Because the shared body is a snippet, the new host gets exactly what
  `app.inflect.bg` serves: HTTP/3, cache headers, the 110 MB body limit and
  the proxy settings.
- **Applying it.** The repo Caddyfile reaches the VM only through the
  `VM apply` actions `caddy-preflight` and `caddy-apply`. `caddy_apply`
  already asks every hostname the new file serves and restores the old file
  if one does not answer. A hostname the push adds has no certificate until
  Caddy obtains one after the reload, so each host is now asked up to six
  times, ten seconds apart, before it counts as down.
- **Health.** `HEALTH_ORIGINS` gains `https://audit.infleqt.io`, so a full
  apply reports a dead audit host instead of a clean deploy.
- **Verification.** A new read-only `VM check` action, `audit-domain`:
  - the A records the name resolves to from the VM, and whether they are the
    VM's own external address (from the metadata server);
  - HTTPS `/api/readyz` on the audit host and on `app.inflect.bg`;
  - the app's settings for the domain and for client files, each reduced to a
    shape: the audit hosts, the senders' domains, the virus-scan mode, whether
    a scanner host is set, the upload limit and the number of allowed types;
  - the ClamAV container's health.

## Files

| File | Role |
| --- | --- |
| `deploy/caddy/Caddyfile` | the `audit.infleqt.io` site block |
| `deploy/apply.sh` | the audit origin in `HEALTH_ORIGINS`; the hostname retry in `caddy_apply` |
| `deploy/vm-check/remote.sh`, `vm.sh`, `.github/workflows/vm-check.yml` | the `audit-domain` check |
| `tests/guards/vm-check-workflow.test.ts` | the app-exec count, and the check run against fake docker, curl and getent |
| `docs/deployment.md` | the health paragraph and the check list |

## Decisions

- **The sender is not set by this change.** `AUDIT_EDITION_SMTP_FROM` lives
  in the VM's `.env.prod`. The repo does not hold it, and it is set only after
  the mail relay has verified `infleqt.io` (decision 182). Setting it earlier
  would make every audit-firm email fail with 550, as the `inflect.app`
  default did (`sender-identity.ts`). The check prints its domain once set.
- **The check prints shapes, not values.** The workflow's logs are public. A
  sender is reduced to its domain, a scanner host to set or unset, and a size
  to digits. No other variable is read.
- **The check is written without arrows or `>`.** The guard's "writes no
  file" scan reads any `>` as a redirect, so the `node -e` reader uses
  `function` and `\u003e`.
- **mawk.** Debian's awk has no interval expressions, so the IP pattern is
  spelled out.
