---
route: /t/[tenantSlug]/admin/pm/import
---

# {{ui:modules.pm.import.title}}

The {{ui:modules.pm.import.title}} page brings work items into {{ui:modules.names.PM}} from another tracker or a spreadsheet, and lists every import your workspace has made. Nothing is written until somebody starts an import, and an import can be undone for 30 days.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.import.title}} card, click **{{ui:modules.pm.settings.sections.import.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Open the page, see the imports, connect a tracker, import, undo | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

An import is made by a signed-in person. An API key and an agent cannot make one. If your workspace uses custom roles, somebody may be able to open the settings and not to change them. They read: {{ui:modules.pm.import.readOnly}}

The page works only where whoever runs your Inflect installation has switched imports on. Imports from Jira and from Linear each have a switch of their own.

## What it is for

Use it when a team moves its work here, or to bring a list from a spreadsheet. The step-by-step guides are [Move from Jira](../../how-to/projects/move-from-jira.md), [Move from Linear](../../how-to/projects/move-from-linear.md) and [Move from Asana, or from any CSV file](../../how-to/projects/move-from-asana-or-a-csv-file.md). Each says what does not come over.

## What you see

**{{ui:modules.pm.import.csvImport}}**, at the top right, takes a file.

**{{ui:modules.pm.import.sources.heading}}** and **{{ui:modules.pm.import.linear.sources.heading}}** list the sites and workspaces somebody connected. Each line gives its address, the last four characters of its token or key, who connected it and when it was last used. A token or key that nothing has used for 30 days is removed.

**The imports** come below, the newest first. Each shows who started it, when, its result in items created and rows refused, and its status:

| Status | What it means |
| --- | --- |
| {{ui:modules.pm.import.status.MAPPING}} | Waiting for somebody to say what each column or status becomes |
| {{ui:modules.pm.import.status.CHECKING}} | Being read. Nothing is written yet |
| {{ui:modules.pm.import.status.CHECKED}} | Ready to be read through and started |
| {{ui:modules.pm.import.status.IMPORTING}} | Items are being created |
| {{ui:modules.pm.import.status.STOPPED}} | Somebody stopped it. It can go on from there |
| {{ui:modules.pm.import.status.FAILED}} | It ended by itself, and its page says why |
| {{ui:modules.pm.import.status.COMPLETED}} | Done |
| {{ui:modules.pm.import.status.UNDOING}} and {{ui:modules.pm.import.status.UNDONE}} | Its items are being deleted, or were |
| {{ui:modules.pm.import.status.CANCELLED}} | Given up before anything was written |

## What you can do

- **Bring a CSV file.** Click **{{ui:modules.pm.import.csvImport}}** and choose it. A file holds up to 10 MB, 100,000 rows and 1,000 columns, with a header row.
- **Connect Jira.** Click **{{ui:modules.pm.import.sources.connectJira}}** and give the site's address, the account's email and an API token. It must be a Jira Cloud site.
- **Connect Linear.** Click **{{ui:modules.pm.import.linear.sources.connectLinear}}** and give an API key.
- **Start an import from a connected tracker.** Click **{{ui:modules.pm.import.sources.importFrom}}** or **{{ui:modules.pm.import.linear.sources.importFrom}}** and choose one project or team. For Jira you can add a **{{ui:modules.pm.import.sources.jql}}**.
- **Connect again** with a new token when the old one was refused.
- **Remove a connected site or workspace.** This destroys the token here. Revoke it in Atlassian or Linear as well. What was imported stays.
- **Open an import** by its name, to go on with it or to read what it did.

## What happens next

A new import opens [its own page](import-detail.md), where you map, check and start it. A workspace runs one import at a time. An import that nobody starts is cancelled after 30 days.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.import.empty}} | Nobody has imported anything | Start with one of the three guides above |
| {{ui:modules.pm.import.closed}} | Imports are switched off for this installation | Ask whoever runs it |
| {{ui:modules.pm.import.sources.closed}} | The same, for Jira only | Ask whoever runs it, or import a CSV file |
| {{ui:modules.pm.import.sources.refused}} | The token was revoked or has expired | Click **{{ui:modules.pm.import.sources.connectAgain}}** |
| {{ui:modules.pm.import.uploadFailed}} | The file is too large, empty, or has a column without a name | Read the message, mend the file and choose it again |

## Related

- [One import](import-detail.md)
- [Move from Jira](../../how-to/projects/move-from-jira.md), [from Linear](../../how-to/projects/move-from-linear.md), and [from Asana or a CSV file](../../how-to/projects/move-from-asana-or-a-csv-file.md)
- [{{ui:modules.pm.workItems.projects.title}}](../projects/projects.md)
