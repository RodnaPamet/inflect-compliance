# Move from Linear

Bring a Linear team into {{ui:modules.names.PM}}, the project module, with its comments, files, relations and history. You connect your Linear workspace, choose one team, say what its statuses become, and check the result before anything is written. An import can be undone for 30 days.

If your workspace has imports from Linear switched off, export the team's issues as a CSV file and use [Move from Asana, or from any CSV file](move-from-asana-or-a-csv-file.md) instead.

## Before you start

- You need the {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} role in {{ui:modules.names.PM}}. An import is made by a signed-in person, never by an API key or an agent.
- Whoever runs your Inflect installation switches imports on, and imports from Linear separately. If the {{ui:modules.pm.import.title}} page says {{ui:modules.pm.import.closed}} or does not show {{ui:modules.pm.import.linear.sources.heading}}, ask them.
- You need a personal API key of a Linear account that can see the team. {{ui:modules.pm.import.linear.sources.tokenHint}} A key that may only read is enough.
- Decide which team of yours the items belong to. An import makes no states and no work item types of its own, so add the ones you want first, under {{ui:modules.pm.settings.nav.teams}} and {{ui:modules.pm.settings.nav.workItemTypes}} in the module's settings.
- Invite the people whose work you are moving. The import matches a Linear person only to somebody who is already a member of the workspace, and it invites nobody.

## Connect your Linear workspace

1. On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.import.title}} card, click **{{ui:modules.pm.settings.sections.import.open}}**.
2. Under **{{ui:modules.pm.import.linear.sources.heading}}**, click **{{ui:modules.pm.import.linear.sources.connectLinear}}**.
3. Paste the **{{ui:modules.pm.import.linear.sources.token}}** and click **{{ui:modules.pm.import.sources.connect}}**. Inflect checks the key with Linear before it keeps anything. If Linear refuses it, the dialog stays open and says why.

The key is stored encrypted, only its last four characters are shown again, and it is removed after 30 days without use.

## Import a team

1. On the workspace you connected, click **{{ui:modules.pm.import.linear.sources.importFrom}}**, choose the **{{ui:modules.pm.import.linear.sources.project}}** and click **{{ui:modules.pm.import.sources.continue}}**. The import's own page opens.
2. Under **{{ui:modules.pm.import.target}}**, choose **{{ui:modules.pm.import.targetNew}}** and give it a team, a name and a key prefix. Use the Linear team's own key as the prefix to keep your issues' keys: `ENG-12` stays `ENG-12`. A prefix has 2 to 10 capital letters and digits and begins with a letter. In **{{ui:modules.pm.import.targetExisting}}** every item takes a new number.
3. Click **{{ui:modules.pm.import.jira.suggest}}**. It fills in what each status becomes and leaves alone anything you already chose. Go through the suggestions and change what is wrong.
4. Choose the **{{ui:modules.pm.import.linear.defaultType}}**. Linear has no issue types, so every item takes this one.
5. Under **{{ui:modules.pm.import.linear.links}}**, check what each kind of relation becomes. {{ui:modules.pm.import.linear.linkType.similar}} is left out unless you choose otherwise.
6. Fill in **{{ui:modules.pm.import.defaults}}** if the type you chose requires a due date, a start date or a priority that Linear may leave empty.
7. Click **{{ui:modules.pm.import.saveMapping}}**, then **{{ui:modules.pm.import.jira.say.checkFile}}**. Inflect reads the team from Linear. Nothing is written yet. A large team takes a while, and you can leave the page.
8. Under **{{ui:modules.pm.import.peopleHeading}}**, check who each Linear person is. Somebody with the same email address in this workspace is suggested. Choose the others, or **{{ui:modules.pm.import.nobody}}**. Click **{{ui:modules.pm.import.savePeople}}**, then **{{ui:modules.pm.import.jira.say.checkFile}}** again.
9. Read **{{ui:modules.pm.import.checkHeading}}**: how many of each kind it will create, what it will refuse and why, and what it counts and leaves out.
10. Click **{{ui:modules.pm.import.import}}**. The page shows the progress. You can press **{{ui:modules.pm.import.stop}}** and later **{{ui:modules.pm.import.resume}}**. When it ends, whoever started it gets one notification in the {{ui:modules.pm.nav.inbox}}.

## What comes over

| In Linear | In {{ui:modules.names.PM}} |
| --- | --- |
| Issue, archived ones too | A work item. Search also finds it by its old key |
| Title and description | Its title and description. A table becomes one line for each row, and a picture inside the text becomes its name. The picture itself comes as an attachment |
| Status | What you chose. A status you did not map takes the team's default state |
| Priority | The same priority: the two products have the same five |
| Assignee | The member you chose, or nobody |
| Sub-issue | A sub-item, up to five levels deep. An issue nested deeper comes without its parent |
| Labels | Labels. One in a group reads "Group: label" |
| Cycle | A cycle that ends today or later becomes a cycle of the team, when it lasts at most 16 weeks and overlaps no other. Every other cycle becomes a label, such as "Cycle 12" |
| Project | A milestone, with the project's target date as its date. A project's own milestones become labels, such as "Milestone: Beta" |
| Due date, created, completed and cancelled dates | The same dates |
| Estimate | The estimate, on a team that estimates in points. Only whole points from 0 to 100 |
| Comments | Comments, each led by a line that says it was imported, who wrote it and when. A comment on a passage quotes the passage |
| Relations | {{ui:modules.pm.import.jira.link.BLOCKS}} or {{ui:modules.pm.import.jira.link.RELATES}}, as you chose. Both issues must be in the import |
| Files in a description or a comment | Attachments, within your workspace's file limits. Each is checked for malware before anybody can open it |
| History, and the keys the issue had before | Shown under {{ui:modules.pm.workItems.imported.heading}} in the item's {{ui:modules.pm.workItems.detail.activity}} |

## What does not come over

The import's page names all of it before you start, under **{{ui:modules.pm.import.left.heading}}**.

**Counted,** after the check:

- initiatives;
- issues in the trash;
- reactions;
- links to other services, such as pull requests;
- the comments of an issue past its newest 1,000;
- relations of the types you set to {{ui:modules.pm.import.jira.link.ignore}};
- the estimate of an issue, when your team does not estimate in points;
- values of fields that your work item type does not show.

**Never read, so not counted.** Note these down in Linear before you leave it if you need them:

- who created an issue and who subscribes to it, its SLA and its customer requests;
- the descriptions, updates and documents of projects;
- cycles and projects that no issue is in;
- saved views, templates and automations.

**Refused,** each with its reason and a count: a file larger than your workspace allows, a relation to an issue of another team, an issue without a title, and so on. Click **{{ui:modules.pm.import.jira.say.downloadRefused}}** after the import for the list as a CSV file.

## What happens next

- Open the project from **{{ui:modules.pm.nav.projects}}**. Nobody was sent an email or a notification for the imported items.
- Work that was done in Linear is not counted as done here on the day of the import. {{ui:modules.pm.nav.analytics}} treats an imported item as one that arrived.
- If people go on working in Linear for a while, open the import and click **{{ui:modules.pm.import.importAgain}}**. It adds what is new and updates the title, description, priority and dates of the items nobody has changed here. An item that somebody edited here is left as it is and counted as {{ui:modules.pm.import.outcome.KEPT_EDITED}}.
- To take the import back, click **{{ui:modules.pm.import.undo}}** within 30 days and type the project's key prefix. It deletes the items nobody has worked on since, and the project too if nothing is left in it. An item that somebody changed, commented on, linked or recorded time on stays.
- To try another mapping, undo the import, then click **{{ui:modules.pm.import.importAgain}}** and change what was wrong. The team's work is made again as the new mapping says, with the same keys when you use the same key prefix. Items that stayed after the undo are not made twice.
- When you are done, click **{{ui:modules.pm.import.sources.remove}}** on the connected workspace. This destroys the key here. Revoke it in your Linear account as well.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.import.linear.sources.refused}} | The key was revoked, or the account lost access | Create a new key and click **{{ui:modules.pm.import.sources.connectAgain}}** |
| {{ui:modules.pm.import.linear.sources.closed}} | Imports from Linear are switched off here | Ask whoever runs your Inflect installation, or import a CSV file |
| {{ui:modules.pm.import.linear.code.SOURCE_RATE_LIMITED}} | Linear limits how much may be read in an hour. Inflect waits when Linear asks it to, and here it was asked to wait for too long | Later, click **{{ui:modules.pm.import.jira.say.checkFile}}** again, or **{{ui:modules.pm.import.resume}}** if the import had begun. It goes on from where it stopped |
| A message that open items miss a required field | The type you chose requires a field that Linear left empty | Set a default for it, or choose another type, save the mapping and check again |
| **Confirm who each person of the file is first.** | Some people have no decision yet | Go through {{ui:modules.pm.import.peopleHeading}}, click **{{ui:modules.pm.import.savePeople}}** and check again |
| A message that the key prefix is or was used | A prefix is never given to a second project. Only the same Linear team, imported again after an undo, gets its own prefix back | Choose another prefix, or use **{{ui:modules.pm.import.importAgain}}** on the earlier import |
| A message that an earlier import already made this project here | The project from that import is still here, with another team or key prefix | Choose its team and its prefix to go on with it, or undo that import first |

The [{{ui:modules.pm.import.title}}](../../guide/projects-settings/import.md) and [one import](../../guide/projects-settings/import-detail.md) guides explain every part of the two pages.
