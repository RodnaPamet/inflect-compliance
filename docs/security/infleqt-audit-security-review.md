# Security review of Infleqt Audit: the edition and the Client role

> **Status: historical record (2026-12-28)** — what was examined, found, fixed
> and accepted before the first release (#6249). What the product does today is
> in [`docs/infleqt-audit-roadmap.md`](../infleqt-audit-roadmap.md), "Current
> state"; the tests named here are what keeps each boundary.

The review was made on 25 and 26 December 2026, before any audit firm used the
product. Every statement below was read again against the code on 28 December.
"Held by" names a test file; `client-scope` and the like are under `tests/unit`,
`tests/integration` or `tests/guards` as written.

It was a reading of the code with tests run against a real database. It was not
a penetration test by an outside party, and nobody tried it on the live server.

## Who is kept from what

| Person | May reach | Must never reach |
| --- | --- | --- |
| A user of the client company (Client) | Its own pages, the requests out with its company, files on them | The auditors' product, drafts, notes, findings, another client, another firm |
| A firm's staff (Auditor) | The clients they are put on | The firm's other clients |
| A firm's partner or manager | Every client of the firm | Another firm; what the edition hides |
| Somebody who left the firm | Nothing of the firm | Every client of it |
| Anybody of Inflect Compliance | What they reached before | Any audit firm |

## What was examined, and what holds it

### Sign-in on two hosts

One app answers on Inflect Compliance's host and on the audit host. A sign-in
ends on the host it started on only when that host is exactly one of
`AUDIT_EDITION_HOSTS`; any other host gets the configured address, so a made-up
`Host` header cannot choose where an identity provider sends somebody. The session
cookie names no domain, so each host keeps its own. A host decides the wording and
never what a person reaches: that is the organization's edition.

Held by `tests/unit/next-auth-host-route.test.ts` (the real sign-in handler, both
hosts at once) and `tests/unit/verify-email-redirect-host.test.ts`. **It has run on
one host only outside tests:** the audit host has no DNS record.

### The edition

The list of what an audit firm has is an allowlist
(`src/lib/edition/edition.ts`), asked at the edge, in the API's context builders
and in the page layout. The doors that need no session and lead to something the
edition does not have (MCP, A2A, webhooks, the public trust center and others)
refuse an audit workspace too. Only the platform operator changes an
organization's edition.

**Three doors without a session stay open, on purpose**, because what they serve is
in the edition: the link that shares a frozen audit pack (anybody who has it, until
it expires, 30 days unless its maker chose otherwise and never more than 365, or is
revoked), the provisioning of members by a directory (SCIM, by its token), and
invitations (by their link). An API key opens the parts of the workspace its scopes
name. What outlives the person who made it is in "What is open".

Held by `tests/unit/edition-route-walk.test.ts` (every page and API route on disk,
as every role but the Client, which has its own walk below; and the list of doors
left open, each with its reason), `tests/unit/product-edition-gate.test.ts`,
`tests/integration/edition-side-doors.test.ts`,
`tests/integration/org-product-edition.test.ts`,
`tests/integration/edition-firm-isolation.test.ts` (two firms, two clients each)
and `tests/guards/product-edition-single-writer.test.ts`.

### The Client role

A Client holds no permission. It reaches its own namespace, the 15 writes named in
`CLIENT_WRITE_TEMPLATES` and its MFA pages, and is refused elsewhere at the edge, in
the API's context builders and in the layout. Within the namespace one module
decides which requests it sees and what it may do. A request it does not see reads
as missing.

| Boundary | Held by |
| --- | --- |
| No other page or API route, by any method | `tests/unit/client-edge-allowlist.test.ts`, `tests/unit/client-confinement-every-route.test.ts`, `tests/unit/client-server-gates.test.ts` |
| Each level sees and does only its own | `tests/unit/client-scope-rules.test.ts`, `tests/unit/client-scope-policy.test.ts`, `tests/integration/client-scope.test.ts` |
| Every act on a request is refused to a client user it is not for, to a sibling client of the same firm and to somebody not asked | `tests/integration/evidence-request-refusals.test.ts` |
| An answer holds an exact list of keys, and nothing the firm keeps for itself | `tests/integration/client-request-payloads.test.ts`, `tests/guards/client-evidence-through-request.test.ts` |
| Drafts and other people's uploads | `tests/integration/client-exchange-hardening.test.ts` |
| A second step at every sign-in, a code from an authenticator app or a passkey, also when the policy cannot be read | `tests/unit/mfa-per-workspace.test.ts`, `tests/integration/client-invite.test.ts` |
| The whole exchange in a browser | `tests/e2e/client-exchange.spec.ts` |
| The nightly scan signs in as a Client, and starts at a home that links a request | `.github/workflows/dast.yml`, `tests/integration/client-seeded-request.test.ts`, `docs/dast.md` |

### The firm, and leaving it

Leaving the firm ends every membership the person holds in its clients, however it
was made, except one as a Client or an External auditor. A client they were the
only Partner of passes to whoever removes them. The invitations open to their
address stop working. Moving down from partner or manager to Auditor does the same
with the clients they opened. Putting somebody on a client, removing them and
changing their role wait for each other on one row.

Since 29 December 2026 the API keys and pack links they made in those clients, and the
invitations they sent there, stop in the same act, and stay stopped if the person comes
back. A SCIM token goes on, with a warning: see "What is open", item 1.

Held by `tests/integration/firm-leavers.test.ts`,
`tests/integration/org-membership-lock.test.ts` and
`tests/integration/firm-client-team.test.ts`.

### Invitations

One function writes a Client, an invitation by a partner or manager. A person is
never both the firm's and the client's in one workspace. An invitation is used
once, and only by the address it names.

Held by `tests/integration/client-invite.test.ts`,
`tests/unit/client-role-writers.test.ts` (a census of every file that could write
the role) and
`tests/integration/oauth-first-sign-in-redeems-invitation.test.ts`.

### Files

**Until the request is accepted**, a client's upload is read only through its own
request, by somebody who may see that request, and always as a download.
**Accepting it puts the file in the client workspace's evidence register**, which is
what acceptance is for. From then on anybody of the firm on that client who may
download evidence can open it there, a picture or a PDF also inside the page, and so
can an External auditor who was given that evidence with downloads. The client
company still reaches it through the request alone.

While files are on the server's disk each answer carries `nosniff`. Once they are in
a bucket the answer is a signed address, still marked as a download but without that
header. A key is held to its own workspace and refused with `..` in it. A file sent
in pieces is asked about at every step and again when it is recorded, as the person
who sent it; a signed address to the bucket works for 15 minutes and for one piece of
one exact length.

Held by `tests/integration/client-exchange-hardening.test.ts`,
`tests/integration/evidence-request-uploads-in-pieces.test.ts`,
`tests/integration/uploads-in-pieces-rules.test.ts`,
`tests/unit/storage-keys.test.ts` and
`tests/guards/stored-objects-read-from-their-own-store.test.ts`. A real bucket was
never reached by a test; `VM check` with `file-store` is the first proof.

**Files are not checked for viruses** (accepted, below). A file an earlier check
found infected stays blocked, and the same bytes are refused when they come again:
`tests/guards/upload-paths-refuse-known-infected-files.test.ts`.

### Email

Every link in an email about an audit firm's workspace goes to the configured audit
host, never to one a request named. A client user is emailed about requests asked of
them only, and each link opens the client's own pages.

Held by `tests/unit/workspace-email-links.test.ts`,
`tests/integration/client-request-emails.test.ts` and
`tests/integration/client-notifications.test.ts`.

### Deletion periods

A firm sets 1 to 15 years for a client's files. Nothing is deleted without a
period, before it, or while the request is part of a live audit. Each deletion is
decided again under a lock.

Held by `tests/integration/client-file-retention.test.ts` and
`tests/unit/client-file-retention-bounds.test.ts`. A deleted file can remain in the
backups for up to 30 days: `docs/data-retention.md`, "Deleted files in the backups".

## What was found and fixed

All of it was merged between 26 and 28 December 2026, each fix with a test that
fails without it.

| Found | Fixed in |
| --- | --- |
| Whoever left a firm could keep a client when their role there had been changed on the client's own page | #6833 |
| A partner or manager moved down to Auditor stayed Partner of the clients they had opened | #6833 |
| Open invitations of somebody who left still worked | #6833 |
| Somebody put on a client at the moment they left stayed on it | #6833 |
| Hidden pages under Risks, Audits and Frameworks opened (AI systems, NIS2) | #6830 |
| The daily summary of a client could go to an outside AI model where one is set | #6830 |
| An organization could be switched to the audit edition with integrations or modules still running | #6830 |
| A Microsoft group mapping could move an External auditor into a product role | #6829 |
| A person could remove their last second factor, which left a password alone to set up the next | #6829 |
| A session refreshed after its person became a Client was not asked for the code | #6829 |
| Email verification came back to the other host and lost the invitation | #6829 |
| A new person's first Google or Microsoft sign-in used up their invitation and gave them nothing | #6832 |
| A stored file key with `..` passed the workspace check, so a pack export could reach another workspace's file | #6865 |
| Continuous backup copied the pieces of uploads in progress, cancelled ones too, and kept them 30 days | the pull request that adds this document |
| Continuous backup never copied an uploaded file with `.tmp.` in its own name | the pull request that adds this document |

An External auditor whom a past Microsoft sign-in had already moved stays moved.
The audit log shows them: `MEMBER_ROLE_CHANGED` from `EXTERNAL_AUDITOR`, source
`entra_group_sync`.

## People who left before the fix

#6833 changes what happens when somebody leaves. It does not touch who had already
left. **Who is left over:** somebody with an active membership in a client of an
audit firm, as Partner, Manager or Auditor, who is not in the firm. Their sign-in
opens that client. It came about when their role was changed on the client's
Members page, or the client's ownership was passed on, before they left.

`VM check` with `firm-leavers` counts them. It reads only, and prints one row of
numbers, with no firm, client or person.

| Column | Meaning |
| --- | --- |
| `audit_firms`, `clients_with_people`, `memberships` | What was looked at. With 0 firms the rest says nothing |
| `still_there_after_leaving` | **Left over. Should be 0.** Not in the firm, with a membership from before they left it |
| `others_outside_the_firm` | Not in the firm either, but never was, or came to the client after leaving: somebody invited on the client's own Members page, or added by SCIM. Can be right, so look at who they are |
| `staff_outside_the_team_panel` | The firm's staff holding a client as Partner, or not through the Team panel. Can be right |
| `keys_of_people_who_left` | API keys that work, made by somebody who no longer opens that client: from before leaving stopped them. The client's Members and API keys pages list them, to stop one at a time |
| `pack_links_of_people_who_left` | The same for the links that share an audit pack |
| `scim_tokens` | Every SCIM token that works. One made before 29 December 2026 does not say who made it: the client's audit log does (`SCIM_TOKEN_CREATED`) |

**What removes one.** On the firm's own Members page a Partner chooses Add member,
adds the person as an Auditor, and then removes them. The removal ends every client
they hold and hands over any they were the only Partner of. Removing them on the
client's own Members page works too, unless they are its last Manager or last
Partner. Nothing removes them by itself, on purpose: the check cannot tell a
leftover from somebody the client wants.

An invitation still open when its person left before #6833 is not counted: the
address on it is encrypted, so the database cannot compare it. Such an invitation
lives 7 days, so none is left after 2 January 2027.

Held by `tests/integration/firm-leavers-check.test.ts`: the check's own query, on a
healthy firm, on leftovers made as the old release left them, and on the way out.

## What was accepted

| Accepted | By, and why |
| --- | --- |
| **No virus check on uploads** in Compliance and Audit. An infected file from a client reaches whoever downloads it, and only their own computer can stop it | The owner, decision 188 |
| **No limit on a file's size.** While files are on the server's disk, one that would leave less than 10 GB free (a fifth of a smaller disk) is refused | The owner, decision 189 |
| **One server for both products.** An outage or a bad deploy takes both down, and the firms' data is kept apart by the database's row rules, not by a machine | The owner, decision 2 |
| Somebody who opens a firm invitation at the very instant they are removed can still join again | Seen in the review of #6833. The removal is in the firm's trail, and removing them again works |
| A partner or manager reaches every client of the firm | The owner, decision 20 |

## What is open

1. **Two things go on after a Partner or Manager leaves,** by the owner's decision of
   29 December 2026. **A SCIM token, which adds and removes members,** is the
   directory's, so whoever still holds one can let somebody in: replace it on the
   client's SCIM page. The dialog that ends the membership says so. And **the keys and
   pack links of people who had left before that date** still work until somebody stops
   each one, from the list on the client's Members page or API keys page. The check
   above counts all three.
2. **The nightly scan reads the Client's pages and attacks nothing.** No finished
   scan has yet read a request page: the seeded request is new with this document,
   and the first report that lists its address is the proof. The weekly attacking
   scan signs in as owners of other workspaces, never as a Client or as anybody of an
   audit firm.
3. **Nothing was tried on the audit host**, because it has no DNS record: its
   certificate, its sign-in callbacks and its emails are proved by tests alone.
4. **Putting uploaded files back from the backup has not been tried.** The drill
   of 2026-12-28 showed that every file the restored database lists is in the
   backup at its full size. See [`docs/disaster-recovery.md`](../disaster-recovery.md#what-the-backups-hold-of-the-client-exchange).

What the owner has to do before the first firm is in one list in the roadmap,
["Before the first firm"](../infleqt-audit-roadmap.md#before-the-first-firm).
