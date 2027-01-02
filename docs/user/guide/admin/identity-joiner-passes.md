---
route: /t/[tenantSlug]/admin/identity-joiner-passes
---

# {{ui:admin.joinerPasses.title}}

The {{ui:admin.joinerPasses.title}} page lists every nightly pass that looks for new starters: who HR reported as joining, the directory account the pass would have created for each, or did create, and why it held back from the rest. Only an Owner can read it.

## Where to find it

On the [{{ui:admin.integrations.title}}](integrations.md) page, click **{{ui:admin.joinerPasses.linkLabel}}** in the header of {{ui:admin.integrations.configuredConnections}}. The link appears for Owners only. The [{{ui:admin.writeLadder.title}}](identity-write-policy.md) page links here too. The breadcrumb reads **{{ui:admin.crumb.dashboard}}** › **{{ui:admin.crumb.admin}}** › **{{ui:admin.crumb.integrations}}** › **{{ui:admin.joinerPasses.breadcrumb}}**, and its steps go back.

## Who can use it

| Action | Roles |
| --- | --- |
| Read the passes and their decisions | Owner |
| Change the {{ui:admin.joinerPasses.map.title}} and the {{ui:admin.joinerPasses.map.fallbackTitle}} | Owner |

Anyone else who opens the page sees **{{ui:admin.joinerPasses.forbidden}}**

## What it is for

{{ui:admin.joinerPasses.intro}} The joiner direction is set on the [{{ui:admin.writeLadder.title}}](identity-write-policy.md) page, separately from leavers.

## What you see

**The passes.** One row per pass, newest first:

| Column | What it shows |
| --- | --- |
| {{ui:admin.integrations.colProvider}} | The directory the pass worked on |
| {{ui:admin.integrations.colStatus}} | How the pass ended: **{{ui:admin.joinerPasses.statusLabel.PASSED}}**, **{{ui:admin.joinerPasses.statusLabel.PARTIAL}}** (at automatic, it created fewer accounts than it planned), **{{ui:admin.joinerPasses.statusLabel.NOT_APPLICABLE}}** (it refused, or every account it planned was held back before any was created) or **{{ui:admin.joinerPasses.statusLabel.ERROR}}** |
| {{ui:admin.joinerPasses.colMode}} | The step it ran at: **{{ui:admin.writeLadder.mode.DRY_RUN}}** or **{{ui:admin.writeLadder.mode.AUTOMATIC}}** |
| {{ui:admin.joinerPasses.colStarters}} | How many new starters HR reported |
| {{ui:admin.joinerPasses.colWouldCreate}} | How many accounts it would create, and how many it did |
| {{ui:admin.joinerPasses.colRan}} | When it ran |

**{{ui:admin.joinerPasses.decisionsTitle}}.** Click a pass to see one row per starter below the table. If the pass refused, its reason is above them in words, such as **{{ui:admin.joinerPasses.refusalLabel.NO_STARTERS}}** or **{{ui:admin.joinerPasses.refusalLabel.NO_DEPARTMENT_MAP}}**. A pass that refused creates no account, even at **{{ui:admin.writeLadder.mode.AUTOMATIC}}**: its rows show what it would have done.

| Column | What it shows |
| --- | --- |
| {{ui:admin.joinerPasses.colStarter}} | The person HR reported as joining, by name and work email, or **{{ui:admin.joinerPasses.starterUnknown}}** |
| {{ui:admin.joinerPasses.colOutcome}} | In words: **{{ui:admin.joinerPasses.outcomeLabel.PLANNED}}**, **{{ui:admin.joinerPasses.outcomeLabel.CREATED}}**, **{{ui:admin.joinerPasses.outcomeLabel.ALREADY_PROVISIONED}}**, **{{ui:admin.joinerPasses.outcomeLabel.NOT_IN_WINDOW}}**, or held back with the reason, such as **{{ui:admin.joinerPasses.outcomeLabel.REFUSED_NO_START_DATE}}** |
| {{ui:admin.joinerPasses.colIntendedAddress}} | The address the new account would have, or has |
| {{ui:admin.joinerPasses.colRosterAddress}} | The work email HR holds for the person |
| {{ui:admin.joinerPasses.colReason}} | Why it was held back, for example because the address is already taken |

## What you can do

The passes run every night at 04:30 UTC. To run one now, click **Run now** for its directory above the table. The page says the pass is queued; it appears in the table when it finishes. A pass run now does exactly what the nightly one would, at the step the joiner direction is on.

**The {{ui:admin.joinerPasses.map.title}}.** Below the passes, the {{ui:admin.joinerPasses.map.title}} says which security group each new starter's account is created in, by their department in HR. Click **{{ui:admin.joinerPasses.map.add}}** to add one: type the department exactly as HR holds it, including capitals and spaces, and the group's identifier in your directory (an Entra group object ID, or an Active Directory group's distinguished name). The group name is optional and is what this page shows. **{{ui:admin.joinerPasses.map.edit}}** changes a department's group; **{{ui:admin.joinerPasses.map.remove}}** removes its rule after a few seconds, and **{{ui:admin.joinerPasses.map.undo}}** in the message keeps it. Removing the last rule makes every pass refuse with **{{ui:admin.joinerPasses.refusalLabel.NO_DEPARTMENT_MAP}}** again.

**The {{ui:admin.joinerPasses.map.fallbackTitle}}.** A starter whose department is not in the map is placed in the fallback group. Click **{{ui:admin.joinerPasses.map.fallbackSet}}** to name it, with both its identifier and its name. Without one, such a starter is held back. Every change to the map and the fallback group is recorded in the audit log.

Before you widen joiners to automatic, check that the intended addresses are the ones IT would have chosen, and that the people held back were held back for a good reason. Accounts are created only through a Microsoft Entra ID connection that has been granted account creation; an Active Directory connection never creates accounts.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:admin.joinerPasses.empty}}** | No joiner pass has run. The direction may be off | Turn on a dry run on the [{{ui:admin.writeLadder.title}}](identity-write-policy.md) page |
| **{{ui:admin.joinerPasses.noDecisions}}** | The pass found no new starter | Nothing |
| **{{ui:admin.joinerPasses.runFailed}}**, or the server's reason | The pass did not start | Act on the reason, or try again |
| **{{ui:admin.joinerPasses.loadFailed}}** | The passes did not load | Reload the page |
| **{{ui:admin.joinerPasses.map.loadFailed}}** | The map did not load | Reload the page |
| **{{ui:admin.joinerPasses.map.failed}}**, or the server's reason | The change was not saved | Act on the reason, or try again |

## Related

- [{{ui:admin.writeLadder.title}}](identity-write-policy.md), where the joiner direction is switched on and widened.
- [{{ui:admin.leaverPasses.title}}](identity-leaver-passes.md), the same for leavers.
- [{{ui:admin.identityWriteJournal.title}}](identity-write-journal.md), every write made to your directory.
