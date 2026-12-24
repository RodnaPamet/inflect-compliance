# 2026-12-22 — Audit-firm email links to the audit domain (Infleqt Audit 5a, part 2 of 3)

## Design

Owner decision 183: every email about an audit firm's workspace links to
`audit.infleqt.io`. Decision 182: Infleqt Audit email leaves from
`noreply@infleqt.io`.

The email templates (`templates.ts`, `digest-templates.ts`,
`leaver-templates.ts`) build every link with `appLink`, against `APP_URL`.
A template knows the workspace's slug, not its edition, and it is called
from about twenty places. So the decision is made where the workspace is
known, which is the send:

```
template ── appLink(path) ──▶ https://app.inflect.bg/t/<slug>/…   (stored in the outbox)
processOutbox ── readTenantEdition(tenantId), once per workspace per pass
              └─ rebaseAppLinks(body, edition) ──▶ https://audit.infleqt.io/t/<slug>/…
```

`rebaseAppLinks` moves only `APP_URL` followed by `/`, and only for an
`AUDIT` workspace. It goes to the FIRST host on `AUDIT_EDITION_HOSTS`, never
a request's host. The invitation email is sent directly rather than queued,
so it does the same with its accept link. It also sets `from` to
`AUDIT_EDITION_SMTP_FROM` for an audit firm's workspace or organization;
until that is set, the value is the deployment sender.

## Files

| File | Role |
| --- | --- |
| `src/lib/edition/workspace-email-links.ts` | `appUrlOrigin`, `auditEditionOrigin`, `workspaceEmailOrigin`, `rebaseAppLinks` |
| `src/app-layer/notifications/processOutbox.ts` | reads each workspace's edition once per pass; rebases text and HTML |
| `src/lib/email/invite-email.ts` | rebases the accept link; the audit sender for an audit firm |
| `tests/unit/workspace-email-links.test.ts` | helper, outbox and invitation cases |
| `tests/integration/processOutbox-usecase.test.ts` | an audit organization's workspace against the real database |

## Decisions

- **At the send, not in the template.** Threading the edition into every
  template call site would touch about twenty callers, and the next one
  could forget. The outbox is the one seam every queued email crosses.
- **Only the deployment's own origin moves.** A plain `split`/`join` on
  `${APP_URL}/`, so a vendor's page, Microsoft's consent page and a
  look-alike host such as `app.inflect.bg.evil.test` are never rewritten.
- **An unreadable edition keeps `APP_URL`.** The email still goes out. A
  link on the other host still works, because the deployment answers on
  both.
- **The compliance digest is not changed.** It carries no link.
- **The vendor-assessment and risk-report emails are not changed.** They
  are features the audit edition refuses, and the vendor links point at a
  public questionnaire, not at a workspace.
- **Account emails are not changed here.** Verification and password reset
  already follow the host they were asked on (0d).
