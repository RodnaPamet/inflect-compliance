# Setting up an audit firm by hand

This runbook takes one audit firm on Infleqt Audit from nothing to its first
client's first submitted answer. A firm is set up by hand and invoiced outside
the product. There is no sign-up page for a firm.

Part 1 is done once, before the first firm. Part 2 is done for each firm. Parts
3 to 5 are the checklist, how to undo a step, and what to do when one fails.

**Who does what**

| Name here | Who it is |
| --- | --- |
| Owner | Approves runs in the `production` environment, and holds the DNS, the sign-in app registrations and the mail relay |
| Operator | Holds the platform key and creates the firm. May be the owner |
| Partner | The firm's own person: `ORG_OWNER` of the organization, shown as **Partner** |
| Client user | A person at the audited company |

**Words.** The firm is an organization. Each company it audits is a workspace
under it, shown as a client. In the commands, replace `example-audit` with the
firm's short name.

**The rule that saves the most trouble.** Set the edition before you invite
anybody (step 2.2). An invitation sent earlier comes from the other product's
address and opens `app.inflect.bg`.

---

## Part 1. Once, before the first firm

Every `VM check` and `VM apply` run below is started from the repository's
Actions tab, on the `main` branch, by choosing the named action. The owner
approves each run. See [deployment.md](../deployment.md), "Named changes without
a key".

### 1.1 The DNS record (owner)

At the DNS provider of `infleqt.io`, add:

| Type | Name | Value | Proxy |
| --- | --- | --- | --- |
| A | `audit` | `34.140.180.255`, the address `app.inflect.bg` has | Off (DNS only) |

Add no `AAAA` record for the name.

**It worked when** `dig +short A audit.infleqt.io` prints that address and
nothing else.

Until the record exists, `caddy-apply` and the full `apply` say that
`audit.infleqt.io` waits for its DNS record and was not checked. Everything else
is applied, but nobody can reach the audit site. Do this step first.

### 1.2 The web server and its certificate (owner)

1. Run `VM check` with `audit-domain`. **Points at this VM** reads `yes`.
2. Run `VM apply` with `caddy-preflight`. It changes nothing. It refuses a record
   that names another machine.
3. Run `VM apply` with `caddy-apply`. It asks every hostname up to six times,
   ten seconds apart, while the certificate is issued. If one does not answer,
   it restores the old file and the run fails. Run it also when the web server
   file has not changed: that is what makes the certificate be asked for again.
4. Run `VM check` with `audit-domain` again.

**It worked when** both `HTTPS …/api/readyz` rows read `200`, and
<https://audit.infleqt.io/login> shows the Infleqt Audit name and the line
"Accounts are created by invitation from your audit firm."

Keep the output of this last `audit-domain` run. Steps 1.4 to 1.7 read it.

### 1.3 Sign-in addresses at Google and Microsoft (owner)

Add these beside the `app.inflect.bg` addresses. Remove nothing.

| Where | Address to add |
| --- | --- |
| Google Cloud console, the sign-in OAuth client, **Authorised redirect URIs** | `https://audit.infleqt.io/api/auth/callback/google` |
| Microsoft Entra admin center, the sign-in app registration, **Authentication**, **Web** redirect URIs | `https://audit.infleqt.io/api/auth/callback/microsoft-entra-id` |

**It worked when** a person who already has an account opens
<https://audit.infleqt.io/login>, clicks each button in turn, and ends signed in
on `audit.infleqt.io`. A missing address shows as the provider's own page saying
`redirect_uri_mismatch` (Google) or `AADSTS50011` (Microsoft).

Also open <https://audit.infleqt.io/api/auth/ui-config>. `credentialsFormHidden`
reads `false`. If it reads `true`, nobody can use an email address and a
password, and every person needs Google or Microsoft.

### 1.4 The sender address (owner)

1. At the mail relay, add and verify `infleqt.io`, with every DNS record the
   relay asks for.
2. Only when the relay shows the domain as verified, add this line to the VM's
   `.env.prod`:

   ```bash
   AUDIT_EDITION_SMTP_FROM=noreply@infleqt.io
   ```

3. Run `VM apply` with `preflight`, then `apply`. It recreates the services with
   the new setting. Expect a short interruption.
4. Run `VM check` with `audit-domain`.

**It worked when** the `AUDIT_EDITION_SMTP_FROM` row reads
`set, domain infleqt.io`, and the partner's invitation (step 2.4) arrives from
that address.

**Never set it before the relay has verified the domain.** The relay then
refuses every email of an audit firm, and nothing on a page says so for the
emails that are queued. Left unset, the emails leave from `SMTP_FROM` and still
arrive, so the unset state is the safe one.

### 1.5 The audit host names (operator)

Leave `AUDIT_EDITION_HOSTS` unset. The app then uses `audit.infleqt.io`.

**It worked when** the `AUDIT_EDITION_HOSTS` row of `audit-domain` reads
`unset (the default, audit.infleqt.io)`. If it names another host first, links in
emails open that one: remove the line from `.env.prod` and run `apply`.

### 1.6 The platform key (operator)

The platform key is what lets the operator set a firm's edition. Ask whether it
is set, without sending or printing it:

```bash
curl -sS -X POST -H 'Content-Type: application/json' \
  -d '{"edition":"AUDIT"}' -w '\n%{http_code}\n' \
  https://audit.infleqt.io/api/admin/organizations/no-such-firm/edition
```

| Answer | Meaning |
| --- | --- |
| `401`, `Unauthorized` | The key is set. Go on |
| `503`, `Platform admin API not configured` | The key is not set |

If it is not set, the owner makes one with `openssl rand -base64 48`, keeps it in
the password manager, adds it to `.env.prod` as `PLATFORM_ADMIN_API_KEY` (at
least 32 characters), runs `VM apply` with `apply`, and asks again. Never put the
key in a chat, an issue or a workflow input: workflow logs are public.

### 1.7 Client files: the kinds and the size (operator)

In the `audit-domain` output, the `FILE_ALLOWED_MIME` row is unset for the
standard list: PDF, Word, Excel, CSV, text, JSON, ZIP and pictures.

A file of any size is accepted. One above 25 MB is sent in the background, in
pieces, and the page shows how far it is. A ZIP for the bulk import can be up to
25 MB. The files bucket is not set up, so files are on the server's disk, and one
that would leave less than 10 GB free there is refused, with a sentence that says
so. `VM check` with `disk` shows the room. The bucket is
[its own runbook](files-bucket.md); do it before a firm sends files of many
gigabytes.

Files are **not** checked for viruses (owner decision, 26 December 2026). Tell
the firm: its people open client files on computers with their own protection.

### 1.8 Continuous backup (owner)

The nightly backup holds the database only. Continuous backup is what copies the
uploaded files. It was turned on on 28 December 2026, and no restore from it has
been tried. **Do both steps before the client uploads anything.**

1. `VM apply`, `continuous-backup-on`. It is safe while it is on, and brings the
   newest scripts to the server. If continuous backup is off, this turns it on; if
   a step then fails, it turns everything off again.
2. Wait 20 minutes. Run the `Restore drill` workflow with `mode: continuous`.
3. `VM check`, `continuous-backup`.

**It worked when** the drill passes **and** the check says it is on and shows
recent times for the newest change, the whole copy and the file copy. Until the
drill passes, it is on and not proved. To turn it off, run
`continuous-backup-off`.

No backup holds `DATA_ENCRYPTION_KEY`: without it, a restored database cannot be
read. A copy has been in Google Secret Manager since 2026-12-29. Confirm that the
key has not been rotated since the copy was last saved
([disaster-recovery.md](../disaster-recovery.md#the-copy-of-the-encryption-key)).

---

## Part 2. For each firm

**Agree with the firm first:** its name; its short name; the partner's full
name and the email address they sign in with; whether that is a Google or a
Microsoft account; and how long it keeps client files (step 2.12).

The short name is 2 to 64 lowercase letters, digits and dashes. It appears in
the firm's web address and in the subject of its invitations. It cannot be
changed, and it stays taken even if the firm is abandoned.

### 2.1 Create the organization (operator)

No page does this, so it is typed into the browser's console.

1. Sign in at <https://audit.infleqt.io> with your own account: with a password,
   Google or Microsoft, not through a workspace's single sign-on. Give your
   sign-in code when asked.
2. Open the browser's developer console on that page and run:

   ```js
   await (await fetch('/api/org', {
     method: 'POST',
     headers: { 'Content-Type': 'application/json' },
     body: JSON.stringify({ name: 'Example Audit', slug: 'example-audit' }),
   })).json()
   ```

3. Open `/org/example-audit`. The first time, it can open "No access yet",
   because your session does not know the new firm. Click the firm's name on
   that page: it opens.

**It worked when** the call answers with the organization and
`role: "ORG_OWNER"`, and <https://audit.infleqt.io/org/example-audit> opens.

| Answer | Meaning |
| --- | --- |
| `401` `Unauthorized` | You are signed out |
| `403` `MFA verification required` | Give your sign-in code, then repeat |
| `400` "Slug must be lowercase alphanumeric + hyphens" | Correct the short name |
| `409` "An organization with slug '…' already exists" | The short name is taken. Choose another |

### 2.2 Make it an audit firm (operator)

Do this **before you invite anybody**. In a terminal on your own computer:

```bash
read -rs PLATFORM_KEY        # paste the key, press Enter; nothing is shown
printf 'X-Platform-Admin-Key: %s' "$PLATFORM_KEY" | curl -sS -X POST -H @- \
  -H 'Content-Type: application/json' -d '{"edition":"AUDIT"}' -w '\n%{http_code}\n' \
  https://audit.infleqt.io/api/admin/organizations/example-audit/edition
unset PLATFORM_KEY
```

**It worked when** the answer is `200` with `"edition":"AUDIT"` and
`"changed":true`. Running it again answers `"changed":false`. Sign out and in
once more: the firm's console then reads **Dashboard**, **Clients** and
**Members**, and roles read Partner, Manager and Auditor.

| Answer | Meaning |
| --- | --- |
| `401` | The key is wrong |
| `503` | The key is not set on the deployment. See 1.6 |
| `404` "Organization not found: …" | The short name is misspelt, or step 2.1 did not finish |

### 2.3 Agree how the partner signs in (operator)

The partner needs no account before the invitation. Ask which address they will
use, and whether it is a Google or a Microsoft account. With either, they sign in
from the invitation. With neither, they create an account with that address and a
password there. A partner who already has an Inflect account uses it.

### 2.4 Invite the partner (operator)

1. Open <https://audit.infleqt.io/org/example-audit> and click **Members**.
2. Click **Invite by email**.
3. Type the partner's address. Choose **Manager**. There is no Partner choice
   here: that comes in step 2.6.
4. Send it. Copy the link from the dialog before you close it: it is shown once.

**It worked when** the dialog reads "Invitation sent". If it reads "Invite
created", the email did not leave: send the link another way.

The email is in English and names the firm by its short name. The invitation
works for that address only, once, for 7 days.

### 2.5 The partner accepts (partner)

1. Open the link. The page reads "You have been invited".
2. Click **Sign in to accept**, and sign in with the invited address: with
   Google, with Microsoft, or with an email address and a password. Somebody new
   can create the account there. A partner who is already signed in sees
   **Accept invitation** instead.

**It worked when** the firm's console opens for the partner, and the partner is
listed on **Members** as Manager.

A partner who belongs to no client is not asked for a sign-in code. The product
asks for it in the first client's workspace (step 2.8).

### 2.6 Make the partner the owner (operator)

1. On **Members**, in the partner's row, click **Change role**.
2. Choose **Partner** and click **Save role**.

**It worked when** the partner's row reads Partner. Only an owner can do this: a
Manager who tries is refused with "Only an organization owner can change an
owner's membership."

### 2.7 The operator leaves the firm

**Do not open a client for the firm, even as a test.** Whoever opens a client
owns it, and cannot remove themselves from the firm afterwards.

The page does not let you remove yourself, so the partner does it:

1. The partner opens **Members**, or reloads it if it was open during step 2.6.
2. In your row, the partner clicks **Remove** and confirms.

Or do it yourself, in the browser's console on `audit.infleqt.io`:

```js
const me = (await (await fetch('/api/auth/session')).json()).user.id;
await (await fetch('/api/org/example-audit/members?userId=' + me, { method: 'DELETE' })).json()
```

**It worked when** the partner's **Members** page no longer lists you, and
`/org/example-audit` no longer opens for you.

| Refusal | Meaning |
| --- | --- |
| `LAST_ORG_OWNER` "Cannot remove the last owner of an organization…" | Step 2.6 is not done |
| `CLIENT_OWNERSHIP_NEEDS_HANDOVER` "You own clients of this firm…" | You opened a client. The partner removes you, and becomes that client's owner |

### 2.8 The first client and the sign-in code (partner)

Follow [Set up a client](../user/how-to/audit-firm/set-up-a-client.md).

When the first client opens, the partner is sent to a page that asks them to set
up a sign-in code, because every sign-in to a workspace owes one. They set up an
authenticator app or a passkey there. Until they do, the firm's console and the
client both lead back to that page. That is the product working. The partner
should have an authenticator app on their phone before this step.

**It worked when** the client is on **Clients**, the partner is its owner, and
its workspace opens.

### 2.9 The client's plan (operator)

This applies only when the deployment bills through Stripe. Ask with the same
key, once per client workspace. `client-one` is the client's short name:

```bash
read -rs PLATFORM_KEY
printf 'X-Platform-Admin-Key: %s' "$PLATFORM_KEY" | curl -sS -X POST -H @- \
  -H 'Content-Type: application/json' -d '{"plan":"ENTERPRISE"}' -w '\n%{http_code}\n' \
  https://audit.infleqt.io/api/admin/tenants/client-one/plan
unset PLATFORM_KEY
```

| Answer | Meaning |
| --- | --- |
| `403` "Plan changes are unavailable in self-hosted mode (every tenant is ENTERPRISE)." | Stripe is off. There is nothing to do, for this client or any other |
| `200` | Stripe is on, and this client now has the plan. Repeat for every client the firm opens: a new one starts on `FREE`, with 10 controls |

### 2.10 Staff and client people (partner)

**Staff.** The partner invites each one from **Members**, as Auditor or Manager,
then puts each Auditor on the clients they work on. They accept as the partner
did (step 2.5).

**Client people.** Follow
[Invite the client's people](../user/how-to/audit-firm/invite-client-people.md).
They sign in from the invitation with Google, with Microsoft, or with a password
account they create there.

**It worked when** the person is in the client people list as active. They set
up a sign-in code before they see anything, as
[Accept your invitation](../user/how-to/audit-client/accept-your-invitation.md)
describes. Their page is `/t/<client>/client`.

### 2.11 The first audit, request and answer

1. **Partner:** in the client's workspace, open **Audit** and create an audit.
2. **Partner or staff:** [send a request](../user/how-to/audit-firm/send-evidence-requests.md)
   to the client user. Choose to email them.
3. **Client user:** [answers it](../user/how-to/audit-client/answer-a-request.md).
   Have one of the files be larger than 25 MB, so the background upload is seen to
   work too. See 1.7.
4. **Client user:** submits it.
5. **Partner or staff:** [reviews it](../user/how-to/audit-firm/review-client-answers.md).

**It worked when** the request reads Submitted on the auditor's side, and the
file opens there. A passing `continuous-backup` check after this
shows the file copied within the last few minutes.

### 2.12 How long client files are kept (partner)

Agree a period with the firm in writing, then set it once for each client:
[Choose how long the client's files are kept](../user/how-to/audit-firm/set-up-a-client.md#choose-how-long-the-clients-files-are-kept).
Without a period, the files are kept.

Tell the firm two things that count towards what it promises its client. A file
on a request goes only once the request or its audit is over. A file accepted
into the evidence register is archived when the period passes and deleted 365
days later.

**It worked when** the client's **Members** page shows the period after a reload.

---

## Part 3. The final checklist

Once per deployment:

- [ ] `audit-domain`: points at this VM `yes`, both addresses `200`.
- [ ] Google and Microsoft sign-in both end on `audit.infleqt.io`.
- [ ] The relay shows `infleqt.io` verified, and the sender row names it. Or both are left alone.
- [ ] The keyless platform call answers `401`.
- [ ] Continuous backup on, and its `continuous` drill passed.
- [ ] The copy of `DATA_ENCRYPTION_KEY` outside the VM is of the key in use now.

Per firm:

- [ ] The edition answer said `AUDIT`, before the first invitation.
- [ ] The partner reads Partner on **Members**.
- [ ] The operator is not on **Members**, and owns no client.
- [ ] The partner has a second person as Partner or Manager. With one owner, a lost sign-in is a lost firm.
- [ ] The first client is open and the partner has set up a sign-in code.
- [ ] Each client's plan is set, or the plan call said Stripe is off.
- [ ] A client user submitted an answer, and its file opened on the auditor's side.
- [ ] The deletion period is agreed and set on the client, and the firm knows files are not checked for viruses.
- [ ] The partner has the link to [the firm's guides](../user/how-to/audit-firm/start-here.md) on the help site.

## Part 4. Undoing a mistake

| What was done | How to undo it |
| --- | --- |
| Wrong DNS record | Correct it, then run `audit-domain`. `app.inflect.bg` is not affected |
| The sender was set and emails do not arrive | Remove `AUDIT_EDITION_SMTP_FROM` from `.env.prod` and run `apply`. Emails that were refused are not sent again: repeat the act that sent them |
| Continuous backup was turned on too early | `continuous-backup-off`. What is in the bucket stays until it expires |
| Wrong name or short name for the firm | An organization cannot be renamed or deleted. Set its edition back with `"COMPLIANCE"` in the call of step 2.2, stay its only member, and create another with a new short name |
| The wrong organization was made an audit firm | The same call with `"COMPLIANCE"`. Nothing is deleted. While it is off, its client users are refused everywhere (`NOT_IN_EDITION`); setting `AUDIT` again lets them back in |
| Invited before the edition was set | On **Members**, revoke the pending invitation. Set the edition. Invite again |
| Invited the wrong address | Revoke the pending invitation. Its link then answers `INVITE_REVOKED` |
| The wrong person joined the firm | An owner clicks **Remove** in their row. If they are a Partner, only another Partner can |
| The wrong person was made Partner | Another Partner changes their role back. The last Partner cannot be changed or removed |
| The operator opened a client | The partner removes the operator and takes the client. The partner deletes the client if it is not wanted |
| A client was opened by mistake | See below. **There is no way back**, and its short name stays taken |
| A client user has the wrong level | Change the level in the client people list. It applies at once |
| The wrong client user was invited | On the client's members page, revoke the invitation under **Pending Invitations**, or **Deactivate** or **Remove** the member |

**Deleting a client.** The firm's **Clients** page has no button for it. A
Partner runs this in the browser's console on `audit.infleqt.io`. Check the name
it prints before the second command:

```js
const list = (await (await fetch('/api/org/example-audit/tenants')).json()).tenants;
const target = list.find((t) => t.slug === 'client-one'); target
```

```js
await (await fetch('/api/org/example-audit/tenants/' + target.id, { method: 'DELETE' })).json()
```

Everybody loses access at once. The data is kept for 90 days and then erased,
apart from records kept for good, such as the audit trail.

## Part 5. When a step fails

| What you see | Cause | What to do |
| --- | --- | --- |
| `VM apply` fails with `audit.infleqt.io -> 000` | The name has a record, but no certificate was issued or the site did not answer | The old file is back in place. Fix 1.1, wait for the DNS to spread, run `caddy-apply` again |
| `/org/<firm>` opens "No access yet" for somebody who belongs to the firm | Their session is older than the membership | Click the firm's name on that page |
| "Invite not available", or "This invitation has already been used", and the person is in no list | The invitation was accepted with another address, or it was revoked | Invite the same address again. The new link works once |
| "This invitation was sent to a different email address…" | They were signed in as somebody else. The invitation is used up | They sign out. Invite again. They sign in with the invited address |
| "New organizations are set up by invitation here." | Somebody tried to register a firm on the audit domain | Correct behaviour. Set the firm up with this runbook |
| "User is already a member of this organization" | There is nothing to invite | Use **Change role** |
| Google or Microsoft says the redirect address does not match | Step 1.3 is missing for that provider | Add the address, try again |
| An invitation email did not arrive | The relay refused it, or it is in spam | Send the copied link another way. Then read the relay's log and 1.4 |
| `403` `MFA verification required` in the console | Your session owes a sign-in code | Open any page, give the code, repeat |
| "Flagged as unsafe" beside a file | The same file was found infected before uploads stopped being checked | Ask for a clean copy |
| A client user sees nothing after accepting | They have not set up a sign-in code, or no request is asked of them | Their page says which. Send a request to them by name |

When none of these fits, stop and keep the `requestId` from the answer. An
engineer finds the failure by it. Do not repeat an invitation or an edition
change to see whether it helps: read the state first, on **Members** and with the
`"changed"` answer of step 2.2.
