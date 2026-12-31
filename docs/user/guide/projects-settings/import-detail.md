---
route: /t/[tenantSlug]/admin/pm/import/[importId]
---

# One import

This page takes one import from its file or tracker to finished work items. You say what each thing becomes, check the result, start the import, and can undo it later.

## Where to find it

On the [{{ui:modules.pm.import.title}}](import.md) page, click an import's name. A new import opens here by itself.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Map, check, start, stop, resume, cancel, import again | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Undo | The same people, if they may also delete work items |

Any of them can go on with an import a colleague started.

## What it is for

Use it to see what an import would do before it does anything, and to find out afterwards what was refused.

## What you see

The page is a column of cards, and each appears when the import reaches it. It reads itself again every few seconds while the import is working.

**{{ui:modules.pm.import.fileHeading}}**, **{{ui:modules.pm.import.jira.heading}}** or **{{ui:modules.pm.import.linear.heading}}.** What is being read. If the import stopped by itself, the reason stands here.

**{{ui:modules.pm.import.mappingHeading}}.** Where the items go and what each thing becomes:

- **{{ui:modules.pm.import.target}}:** a new project with a team, a name and a key prefix, or an existing one. Only a new project can keep the old keys.
- For a file, **{{ui:modules.pm.import.columns}}**, then the values of its status, type and priority columns. Several labels in one cell stand apart by a comma or a semicolon.
- For Jira, its statuses, issue types, priorities and link types. For Linear, its statuses and relations.
- **{{ui:modules.pm.import.defaults}}:** {{ui:modules.pm.import.defaultsHint}}

**{{ui:modules.pm.import.peopleHeading}}.** Everybody the source names, after the first check. Each is {{ui:modules.pm.import.suggested}}, {{ui:modules.pm.import.basis.CHOSEN}}, {{ui:modules.pm.import.nobody}} or {{ui:modules.pm.import.undecided}}.

**{{ui:modules.pm.import.checkHeading}}.** A table of kinds, such as {{ui:modules.pm.import.kind.WORK_ITEM}}, {{ui:modules.pm.import.kind.COMMENT}} and {{ui:modules.pm.import.kind.ATTACHMENT}}, and how many of each have which outcome. Below it stand what the import refuses and what it changes, each reason with its count. Then **{{ui:modules.pm.import.left.heading}}** says what stays behind: the columns you left and how many rows fill them in, or what the tracker holds that does not come over, its custom fields by name. For a tracker, the last sentence names what is never read, and stands there before the first check too.

**{{ui:modules.pm.import.outcomeHeading}}.** The same table, afterwards. The outcomes are:

| Outcome | What it means |
| --- | --- |
| {{ui:modules.pm.import.outcome.CREATED}} | Made by this import, also in place of what an undo had deleted |
| {{ui:modules.pm.import.outcome.UPDATED}} | Made by an earlier import, and brought up to date |
| {{ui:modules.pm.import.outcome.UNCHANGED}} | Here already, and the same |
| {{ui:modules.pm.import.outcome.KEPT_EDITED}} | Somebody edited it here, so it was left alone |
| {{ui:modules.pm.import.outcome.RESTORED}} | The project of an earlier import had been deleted by hand, and it is back |
| {{ui:modules.pm.import.outcome.SKIPPED}} | Somebody deleted it here, or what it belongs to was not imported |
| {{ui:modules.pm.import.outcome.REFUSED}} | It could not be imported, for the reason given |
| {{ui:modules.pm.import.outcome.FAILED}} | It passed the check and could not be written |

## What you can do

- **Save the mapping.** Click **{{ui:modules.pm.import.saveMapping}}**. Every change to it needs a new check.
- **Check.** Click **{{ui:modules.pm.import.checkFile}}**, or **{{ui:modules.pm.import.jira.say.checkFile}}** for a tracker. Nothing is written.
- **Read the tracker again.** **{{ui:modules.pm.import.jira.readAgain}}** or **{{ui:modules.pm.import.linear.readAgain}}** fetches what changed there since the last check. A plain check uses the copy it already has.
- **Decide the people.** Choose a member for each, or {{ui:modules.pm.import.nobody}}, and click **{{ui:modules.pm.import.savePeople}}**. Then check again.
- **Import.** Click **{{ui:modules.pm.import.import}}** once the import reads {{ui:modules.pm.import.status.CHECKED}}.
- **Stop and go on.** **{{ui:modules.pm.import.stop}}** ends it after the items in hand. **{{ui:modules.pm.import.resume}}** goes on from there and makes nothing twice.
- **Cancel.** **{{ui:modules.pm.import.cancel}}** gives up an import that has written nothing.
- **Download what was refused**, as a CSV file with the reason for each.
- **Import again.** **{{ui:modules.pm.import.importAgain}}** starts a new import of the same source. A tracker's mapping comes along. A file's does when the new file has the same header.
- **Undo.** Click **{{ui:modules.pm.import.undo}}** and type the project's key prefix, within 30 days. Items nobody has worked on since are deleted, and so is the project the import made, if nothing is left in it. Items somebody changed, commented on, linked, attached a file to or recorded time on are kept, and so are labels. Where the project stays, you can bring a deleted item back from {{ui:modules.pm.workItems.deleted.title}} for 30 days.

## What happens next

When an import ends, the person who started it gets one notification in the {{ui:modules.pm.nav.inbox}}. Nobody gets an email or a notification for a single imported item, and automation rules do not run for them.

An undo clears the way for another mapping. Importing the same project, team or file again makes the deleted items anew, as the new mapping says. They get their old keys back when you choose the same key prefix. An item that stayed after the undo is not made twice. If the project of the undone import was private, the new one is private with the same people from its first moment, and the page says so before you start.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.import.notChecked}} | The mapping is new or was changed | Save it, then check |
| {{ui:modules.pm.import.encodingGuessed}} | The file does not say how its letters are written | Look at the values under {{ui:modules.pm.import.columns}} |
| {{ui:modules.pm.import.jira.sourceRemoved}} | Somebody removed the connected site | Connect it again and start a new import |
| {{ui:modules.pm.import.code.IMPORTER_REFUSED}} | The role of the person who started it was changed | Somebody who may import opens it and clicks **{{ui:modules.pm.import.resume}}** |
| {{ui:modules.pm.import.code.PARENT_NOT_FOUND}} | A sub-item's parent is not in the source | Set the parent on the item by hand |
| {{ui:modules.pm.import.code.PARENT_NOT_UNIQUE}} | The file names the parent by its title, and more than one row has it | Put the parent's id in that column and import the file, or set the parent by hand |
| {{ui:modules.pm.import.code.FILE_TOO_LARGE}} | An attachment is larger than your workspace allows | See the workspace's limits under {{ui:modules.pm.settings.nav.files}} in the module's settings |

## Related

- [{{ui:modules.pm.import.title}}](import.md)
- [Move from Jira](../../how-to/projects/move-from-jira.md), [from Linear](../../how-to/projects/move-from-linear.md), and [from Asana or a CSV file](../../how-to/projects/move-from-asana-or-a-csv-file.md)
