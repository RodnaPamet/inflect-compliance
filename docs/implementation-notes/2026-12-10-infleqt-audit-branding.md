# 2026-12-10 — Infleqt Audit branding, sign-up and AI (0d)

**Commit:** see the pull request for #6224.

## Design

Two questions, kept apart because they have different answers:

- **A workspace's brand follows its organization's edition.** The side menu
  (name and the "Q as a tick" mark), the workspace's own email defaults
  (`defaultFromName`, `defaultFromEmail` when it has saved none), and whether
  the app mounts the assistant.
- **A signed-out page's brand follows the host.** Nobody is signed in to have
  an edition, so the sign-in page, the register route and the account emails
  (verification, password reset) read the request host. `brandForRequest`
  matches `X-Forwarded-Host`, then `Host`, exactly against
  `AUDIT_EDITION_HOSTS` (default `audit.infleqt.io`).

A host chooses wording and whether sign-up is offered, never reach. The only
place a host value becomes output is an email link, and only a host on the
configured list does.

AI is refused three ways for an audit-edition workspace: every AI route is
outside the edition (0b), the layout mounts no assistant, and the AI feature
gate refuses `AI_NOT_IN_EDITION` before the workspace's own switches.

## Files

| File | Role |
| --- | --- |
| `src/lib/edition/brand.ts` | Pure: names, host normalising and exact matching, account-email name and origin |
| `src/lib/edition/request-brand.ts` | Server: a request's brand from its host |
| `src/components/layout/InfleqtAuditMark.tsx` | The mark |
| `src/app/api/auth/ui-config/route.ts` | Adds `brand` and `selfSignUpOffered` |
| `src/app/api/auth/register/route.ts` | `SIGN_UP_BY_INVITATION_ONLY` for a new organization on an audit host |
| `src/app/login/page.tsx` | Name, mark, and no sign-up link on an audit host (an invitee still registers) |
| `src/components/layout/SidebarNav.tsx` | Name and mark by edition |
| `src/app/t/[tenantSlug]/(app)/layout.tsx` | One edition read for the page gate and the assistant |
| `src/app-layer/ai/risk-assessment/feature-gate.ts` | `AI_NOT_IN_EDITION` |
| `src/app-layer/notifications/settings.ts` | Sender defaults by edition |
| `src/lib/email/sender-identity.ts` | `auditEditionSenderAddress` |
| `src/lib/auth/{password-management,email-verification}.ts` | Host-branded account emails |

## Decisions

- **The AI gate reads the edition in its existing settings read** (a relation
  select), and reads the workspace row only when there is no settings row. A
  separate query would have been a second read on every AI request; reading
  the settings row alone would let an audit workspace that never saved its AI
  settings through.
- **The sender defaults read the edition through the caller's `db` handle**, in
  its transaction. A failed read keeps the sender every workspace had before
  editions existed and logs it: branding must not stop a workspace's email.
- **Sign-up is hidden until the host answers.** The page offers no sign-up
  link before `/api/auth/ui-config` replies, so an invitation-only host never
  flashes one; an older server that sends no `selfSignUpOffered` keeps it.
- **Inflect's own host is unchanged.** Public sign-up there is still an open
  product decision (see the note in the register route) and is not touched.
- **Invitations and the platform's other mail keep the deployment sender**, as
  `tenantEmailEnvelope` already documents; only the account emails asked for on
  an audit host change name and link.
