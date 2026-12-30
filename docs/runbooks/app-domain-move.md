# Moving the product to app.infleqt.io

The product moves from `app.inflect.bg` to `app.infleqt.io`. Both names reach the
same server and the same app. The old one is not switched off: people are sent
on to the new one, and machines keep being answered on it.

**Which address the product uses for itself** is `APP_URL`, `NEXTAUTH_URL` and
`AUTH_URL`. Changing those three is the switch. Everything before it can be done
at any time and changes nothing for anyone.

**Both names work at once** because the app lists them itself (`APP_HOSTS`,
[own-hosts.ts](../../src/lib/http/own-hosts.ts)): a sign-in ends on the host it
began on, a passkey is offered on the host it was made on, and the page editor
connects from either.

## 1. Serve the new name beside the old one

1. **DNS (owner).** At the provider of `infleqt.io`: type `A`, name `app`, value
   `34.140.180.255`, proxy off. No `AAAA` record.
2. **Web server (owner approves).** `VM apply` with `caddy-preflight`, then
   `caddy-apply`. It restarts nothing.
3. **Sign-in and calendar addresses (owner).** Add these beside the
   `app.inflect.bg` ones, and remove nothing:

   | Where | Address |
   | --- | --- |
   | Google, the OAuth client | `https://app.infleqt.io/api/auth/callback/google` |
   | Google, the OAuth client | `https://app.infleqt.io/api/integrations/calendar/callback` |
   | Microsoft, the app registration, Web | `https://app.infleqt.io/api/auth/callback/microsoft-entra-id` |
   | Microsoft, the app registration, Web | `https://app.infleqt.io/api/integrations/calendar/callback` |
   | Microsoft, the app registration, Web | `https://app.infleqt.io/api/integrations/calendar/admin-callback` |

   If customers have connected SharePoint through our own Microsoft app, add
   `https://app.infleqt.io/api/integrations/sharepoint/callback` as well.
4. **Files bucket.** Run the CORS step of [files-bucket.md](files-bucket.md)
   again: `deploy/files-bucket/cors.json` now lists the new name. Until then
   `VM check` `file-store` names it as refused.
5. **Look.** `VM check` with `app-domain`. The name points at the VM, both
   addresses answer 200, and the counts below are known.

**It worked when** a person can sign in on `https://app.infleqt.io/login` with a
password, with Google and with Microsoft, open a workspace, edit a page and
upload a file, while `app.inflect.bg` works as before.

## 2. Read the counts before the switch

| Count in `app-domain` | What it means for the switch |
| --- | --- |
| `people_with_only_an_old_passkey` | Their passkey works on the new name in a browser that supports related origins ([Passkeys](../mfa-session-security.md#passkeys)). In one that does not, the page sends them to the old name, which after the redirect leads nowhere. So ask them to sign in once on the new name and add an authenticator app or a new passkey there, and redirect only when the count is zero or the rest are known to get in. An Owner's second factor can be reset only by another Owner, so check every Owner first |
| `saml_sign_ins` | Our identifier and our reply address both follow the address the sign-in runs on. Each customer adds the new pair at their identity provider BEFORE the redirect: `https://app.infleqt.io/saml/metadata/<workspace>` and `https://app.infleqt.io/api/auth/sso/saml/callback` |
| `oidc_sign_ins` | The same, with one address: `https://app.infleqt.io/api/auth/sso/oidc/callback` |
| `scim_tokens` | Keep working on the old name. Change at the customer's convenience |
| `sharepoint_subscriptions` | Microsoft goes on calling the old name, and a renewal does not change it. They work for as long as the old name answers |
| `peer_agents` | Our agent identity IS the address, so it changes at the switch. The other side refuses us, and we refuse what was addressed to the old identity, until each side has accepted the new card |
| `emails_waiting` | Queued emails keep the old address in their links, which works. For an audit firm's workspace the link is no longer moved to `audit.infleqt.io`. Switch when it is near zero |

## 3. The switch (owner approves)

One pull request, applied with `VM apply` `preflight` and `apply`:

- `APP_URL`, `NEXTAUTH_URL` and `AUTH_URL` set to `https://app.infleqt.io` under
  `environment:` of `app`, `worker`, `a2a-grpc` and `collab` in
  `deploy/docker-compose.prod.yml`. That overrides `.env.prod`, so no secret file
  is touched and the change is reviewed and can be rolled back.
- The checks that name one address: `infra/alerts/` (and the live uptime check),
  `.github/workflows/tls-key-exchange.yml`,
  `.github/workflows/web-bot-auth-directory.yml`,
  `deploy/swap-app-service-account.sh`, `deploy/docker-compose.harness-scanner.yml`
  and the scanner's `baseUrl`, `docs/incident-response.md` and
  `docs/disaster-recovery.md`.

The apply recreates containers: expect a short interruption. Everybody signs in
again on the new name, because a session belongs to one host. Numbers an auditor
typed in a stock count and has not sent are kept by the browser for the old name,
so tell audit firms the day before.

**To go back:** `VM apply` `rollback`. Both names are still served.

Then at the providers, in any order, since the old addresses go on working:
Stripe's webhook, Resend's webhook, and the Slack app's addresses if it is in use.
Google's calendar verification names the home page, the privacy policy and the
domain: verify `infleqt.io` in Search Console and give Google the new addresses.
If the request has not been sent, send it only after the switch.

## 4. Send people on from the old name

A separate Caddyfile change, after some days without trouble. On
`app.inflect.bg`, only a `GET` or `HEAD` for a page answers with a redirect to
the same path and query on the new name. **Never redirected**, because the caller
is a machine, a provider coming back from a consent page, or an open tab, and a
redirect drops a sign-in token or turns a `POST` into a `GET`:

- `/api/*`, `/.well-known/*`, `/_next/*`, `/collab*`, `/lf.a2a.v1.A2AService/*`
- `/manifest.webmanifest`, `/openapi*.json`, `/bots/vendor-monitor`

Start with a temporary redirect (302). Make it permanent (308) after a week: a
browser remembers a permanent one, and it cannot be taken back.

`/.well-known/webauthn` is among the paths above for a second reason: it is what
lets a passkey made on the old name work on the new one, and a browser reads it
from the old name each time.

The old name, its DNS record and its certificate stay. Links in emails, filed
PDFs, customers' API clients and Microsoft's subscriptions keep using it.

## What does not move

- Email goes on leaving from the `inflect.bg` sender until `infleqt.io` is
  verified at the mail relay and `SMTP_FROM` is changed.
- The contact address `privacy@inflect.bg` and the product's name.
- `audit.infleqt.io`, which has [its own runbook](infleqt-audit-first-firm.md).
