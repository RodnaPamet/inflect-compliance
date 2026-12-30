# 2026-12-29 — Keys and links stop with their maker's membership

**Commit:** `Stop what a leaver made in the act that ends the membership`

## Design

An API key and an audit pack's share link were the workspace's: they went on
working after whoever made them had left, and only a VM check for audit firms
counted them. The owner decided on 29 December 2026 that they stop, that the
administrator sees it first, and that nothing of people who had already left is
stopped by the update.

```
the act that ends a membership              the dialog before it
  locks, then ALL membership writes           the same where clauses, read
  stopLeaverAccessInTx ──┐                 ┌── leaver-access-views.ts
     lock the rows FOR UPDATE              │
     keep who has no ACTIVE membership     │
     countLeaverAccess <── one where ──────┘
     stop by maker, one statement a kind
  audit: MEMBER_KEYS_AND_LINKS_STOPPED

making a key or link
  lockActiveMaker: own membership FOR SHARE, ACTIVE, or 403
```

Seven acts call it: removal and deactivation on the Members page, the directory
(SCIM), an access review's close, removal from and demotion in the organization,
taking staff off a client, and removing a workspace.

A module's own things go through a hook it declares (`leaver-access-hooks.ts`):
CRM's quote links, PM's public links and import sources. PM did the last two from
its member removal hook, so a deactivated member kept them; they moved.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/leaver-access.ts` | Per kind: count, read, stop; the audit entry |
| `src/app-layer/usecases/leaver-access-staying.ts` | The same read for what goes on |
| `src/app-layer/usecases/leaver-access-views.ts` | The previews and the list of what leavers still have |
| `src/app-layer/usecases/leaver-access-hooks.ts`, `-types.ts` | The modules' hooks and their interface |
| `src/app-layer/usecases/active-maker.ts` | The question at making |
| `src/lib/leaver-access/` | The kinds and the dialogs' helpers, client-safe |
| `src/components/members/` | The dialog's notice and the list |
| `src/app-layer/notifications/scim-deprovision.ts` | The bell after a directory ended a membership |
| `prisma/migrations/20270329100000_scim_token_maker` | `TenantScimToken.createdByUserId`, nullable |

## Decisions

- **By what is left, not by what was deleted.** A promotion in an audit firm
  deletes the staff assignment and the fan-out makes a membership again; a
  membership given by hand outlives an organization's fan-in.
- **What else stops.** Beside the owner's two: invitations the person sent, peer
  invitations and quote links, which are refused while their maker is gone and
  would open again on return, and the person's import credentials and public
  links, which already ended on removal. PM's webhooks stay as decision 653 says,
  and calendar connections stay as they were (removal only).
- **An already deactivated person.** Removing them, or revoking them in a review,
  stops what they still have, because somebody chose it from a dialog that names
  it. A directory's push stops things only when it is the push that ends the
  membership: directories repeat themselves about people who left long ago.
- **A token whose maker was not recorded** is shown in the dialog of a leaving
  Owner or Admin, the only people who could have made it, and is not in the list
  of what leavers have, because nobody can say its maker left. The SCIM page says
  "Maker not recorded".
- **No check at use** on ordinary keys: it would stop every key of decision 5 at once.
- **During a rolling deploy** the older build ends memberships and stops nothing.
  What it leaves is on the list, with everything else from before.
- **Found on the side.** A share link, and a questionnaire link sent to a
  supplier, still opened after their workspace had been removed. Both now ask for a
  workspace that is still there.
- **An organization's own invitations** (`OrgInvite`) stop with the sender's
  administration, in both editions. Somebody about to be removed could invite a
  second address of their own as an organization Admin, and accept it afterwards:
  that made them an administrator of every workspace again.
- **By maker, not by id.** The first version read the rows and stopped them by a
  list of ids, invitations one at a time. Four hundred invitations took the
  removal past its five seconds, and 40,000 links past the parameters one statement
  takes, so somebody could make themselves impossible to remove. A dialog counts in
  the database and reads the first hundred, those in use first.
- **A name only to whoever may open the record.** An organization's administrator
  sees names in the workspaces they run, and a workspace and a count elsewhere.
- **The list can become empty.** What is meant to go on without its maker is folded,
  and a sync token offers Replace and never Revoke: the button would have ended the
  whole company's sync.
- **A directory asks nobody first**, so Owners and Admins are told by a bell.
