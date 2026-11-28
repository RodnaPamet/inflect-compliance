# 2026-11-28 — Every email in the workspace's language

**Commits:** the `claude/i18n-emails` branch (#5996).

## Design

Owner decision of 2026-11-28: every email is written in the workspace's
default language (`Tenant.defaultLocale`). The task-assigned email and its
bulk digest have been since 2026-11-25. There is no per-person locale, and an
outbox row is sent exactly as it was rendered, so the language is chosen once,
when the email is built.

- **The outbox.** `enqueueEmail` reads the language once per email and hands
  each builder an `EmailWording`: a translator over
  `workspaceText.emails` plus the locale. The task-assigned pair keeps its own
  namespace and now also takes the locale.
- **The due-item digests.** `digest-dispatcher` does the same per digest.
- **Sent outside the outbox.** The weekly compliance digest, the scheduled
  risk report email and a workspace invite read the same setting and the same
  catalogue. An organization has no language of its own, so an organization
  invite stays English.
- **Catalogue text.** A control's name, a questionnaire template or an
  installed policy title is passed through `localizeContentText`, so it reads
  in the email's language. Text a person wrote or renamed goes out as written.
- **Dates.** English keeps `toUTCString()`. Another language gets its own long
  date and time, still in UTC (`emailDate`).

## Files

| File | Role |
|---|---|
| `src/app-layer/notifications/email-wording.ts` | `EmailWording`, `emailWording`, `catalogueText`, `emailDate`, and the shared `htmlMessage`. |
| `src/app-layer/notifications/templates.ts` | The ten outbox builders read their wording from the catalogue; the task-assigned pair translates catalogue task titles. |
| `src/app-layer/notifications/leaver-templates.ts` | The three leaver emails, both audiences. |
| `src/app-layer/notifications/digest-templates.ts` | The deadline, evidence-expiry and vendor-renewal digests. |
| `src/app-layer/notifications/enqueue.ts`, `digest-dispatcher.ts` | Read the workspace's language and pass the wording. |
| `src/app-layer/jobs/compliance-digest.ts` | The weekly digest, text and HTML (`lang` follows the language). |
| `src/lib/email/invite-email.ts`, `create-invite-handler.ts` | A workspace invite reads its workspace's language, and words the role from its code; the HTML now escapes every value. |
| `src/app-layer/usecases/risk-report.ts` | The scheduled report email's subject and line. |
| `messages/{en,bg}.json` | `workspaceText.emails`. |
| `__mocks__/next-intl.js` | The mock `createTranslator` renders ICU `plural` and `select`. |

## Decisions

- **The English catalogue reproduces every email as it was.** Every builder
  was rendered over every branch before and after the change, and the results
  compared. The only difference is that a quoted title's `"` is now `&quot;`
  in the HTML. That renders identically, and it is now escaped like every
  other value.
- **Text lines carry their own padding.** The plain-text bodies align their
  labels (`  Vendor:    Acme`), so each line is one message, and a translator
  aligns the labels in their own language.
- **A digest's reason is re-worded, not translated.** The monitors write an
  English sentence into `DueItem.reason`
  ("Policy review overdue by 3 day(s)"). English keeps it. Another language
  says only how late or how soon („Просрочено с 3 дни“), from the item's
  structured `urgency` and `daysRemaining`; the digest's type column already
  names what kind of item it is. Pattern-matching the English sentence would
  break the day a monitor rewords it.
- **Counts agree with their verbs.** Bulgarian messages that count take the
  count as an ICU plural (`{count, plural, one {…} other {…}}`), including the
  verb („1 елемент няма“, „3 елемента нямат“).
- **No gendered pronoun for a departing worker.** The Bulgarian leaver emails
  say „служителят“ or name the person; they never use „му“ or „ѝ“.
- **The mock learned ICU plurals.** It interpolated `{param}` only, so a
  test of a plural message saw raw ICU syntax. It now renders `plural` and
  `select` with `Intl.PluralRules` for the translator's locale.
- **The invite email escapes what people chose.** It interpolated the
  workspace's name and the inviter's name into its HTML unescaped. Every value
  is escaped now, as in the outbox emails.
- **An invite never fails for want of a language.** If the workspace's
  language cannot be read, the invite goes out in English. The invite row is
  already committed, and `sendInviteEmail` promises never to throw.
- **Still English:** the account emails that belong to no workspace (password
  reset, email verification, MFA) and organization invites.
