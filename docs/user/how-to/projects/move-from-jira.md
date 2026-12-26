# Move from Jira

Bring a Jira Cloud project into {{ui:modules.names.PM}}, the project module, with its comments, attachments, links and history. You connect your Jira site, choose one project, say what its statuses, types and priorities become, and check the result before anything is written. An import can be undone for 30 days.

If your Jira is not on Atlassian's cloud, or your workspace has imports from Jira switched off, export the project as a CSV file and use [Move from Asana, or from any CSV file](move-from-asana-or-a-csv-file.md) instead.

## Before you start

- You need the {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} role in {{ui:modules.names.PM}}. An import is made by a signed-in person, never by an API key or an agent.
- Whoever runs your Inflect installation switches imports on, and imports from Jira separately. If the {{ui:modules.pm.import.title}} page says {{ui:modules.pm.import.closed}} or does not show {{ui:modules.pm.import.sources.heading}}, ask them.
- You need an Atlassian account that can see the whole project, its email address, and an API token of that account. The import reads what that account can see and nothing more.
- Your site's address must end in `.atlassian.net`.
- Decide which team the project belongs to. An import makes no states and no work item types of its own, so add the ones you want to keep first, under {{ui:modules.pm.settings.nav.teams}} and {{ui:modules.pm.settings.nav.workItemTypes}} in the module's settings.
- Invite the people whose work you are moving. The import matches a Jira person only to somebody who is already a member of the workspace, and it invites nobody.

## Connect your Jira site

1. On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.import.title}} card, click **{{ui:modules.pm.settings.sections.import.open}}**.
2. Under **{{ui:modules.pm.import.sources.heading}}**, click **{{ui:modules.pm.import.sources.connectJira}}**.
3. Fill in **{{ui:modules.pm.import.sources.site}}**, **{{ui:modules.pm.import.sources.email}}** and **{{ui:modules.pm.import.sources.token}}**. A **{{ui:modules.pm.import.sources.label}}** helps when you connect more than one site.
4. Click **{{ui:modules.pm.import.sources.connect}}**. Inflect checks the token with Jira before it keeps anything. If Jira refuses it, the dialog stays open and says why.

The token is stored encrypted, only its last four characters are shown again, and it is removed after 30 days without use.

## Import a project

1. On the site you connected, click **{{ui:modules.pm.import.sources.importFrom}}**.
2. Choose the **{{ui:modules.pm.import.sources.project}}**. To bring only a part of it, type a **{{ui:modules.pm.import.sources.jql}}**, on one line. Click **{{ui:modules.pm.import.sources.continue}}**. The import's own page opens.
3. Under **{{ui:modules.pm.import.target}}**, choose **{{ui:modules.pm.import.targetNew}}** and give it a team, a name and a key prefix. Use the Jira project's own key as the prefix to keep your issues' keys: `APP-12` stays `APP-12`. A prefix has 2 to 10 capital letters and digits and begins with a letter. In **{{ui:modules.pm.import.targetExisting}}** every item takes a new number.
4. Click **{{ui:modules.pm.import.jira.suggest}}**. It fills in what each status, type, priority and link type becomes, and leaves alone anything you already chose. Go through the suggestions and change what is wrong.
5. Choose the **{{ui:modules.pm.import.jira.defaultType}}**, for the issue types you did not map. Fill in **{{ui:modules.pm.import.defaults}}** if one of your work item types requires a due date, a start date or a priority that Jira may leave empty.
6. Click **{{ui:modules.pm.import.saveMapping}}**, then **{{ui:modules.pm.import.jira.say.checkFile}}**. Inflect reads the project from Jira. Nothing is written yet. A large project takes a while, and you can leave the page.
7. Under **{{ui:modules.pm.import.peopleHeading}}**, choose who each Jira person is, or **{{ui:modules.pm.import.nobody}}**. Jira often hides email addresses, so expect to choose most of them yourself. Click **{{ui:modules.pm.import.savePeople}}**, then **{{ui:modules.pm.import.jira.say.checkFile}}** again.
8. Read **{{ui:modules.pm.import.checkHeading}}**: how many of each kind it will create, what it will refuse and why, and, under **{{ui:modules.pm.import.left.heading}}**, what stays behind in Jira.
9. Click **{{ui:modules.pm.import.import}}**. The page shows the progress. You can press **{{ui:modules.pm.import.stop}}** and later **{{ui:modules.pm.import.resume}}**. When it ends, whoever started it gets one notification in the {{ui:modules.pm.nav.inbox}}.

**Not sure of the mapping?** Make a first import with a filter that finds only the project's first issues, such as `key <= APP-5`, and look at the items. Then import from the site again without the filter, with the same new project and the same prefix. The rest joins the first few, which stay as they are. Begin with the lowest numbers: a project's numbers only go up, so an issue with a lower number than the last one imported takes a new number.

## What comes over

| In Jira | In {{ui:modules.names.PM}} |
| --- | --- |
| Issue | A work item. Search also finds it by its old key |
| Summary and description | Its title and description. A table becomes one line for each row, and a picture inside the text becomes its name. The picture itself comes as an attachment |
| Type, status and priority | What you chose for each. A status you did not map takes the team's default state |
| Assignee | The member you chose, or nobody |
| Parent issue | The parent item, up to five levels deep. An issue nested deeper comes without its parent |
| Labels and components | Labels |
| Sprints | A sprint that ends today or later becomes a cycle of the team, when it has both dates, lasts at most 16 weeks and overlaps no other cycle. Every other sprint becomes a label, such as "Sprint: Spring 4" |
| Fix versions | The first by release date becomes a milestone. The others become labels, such as "Version: 2.1" |
| Start date, due date, created and resolved dates | The same dates |
| Story points | The estimate, on a team that estimates in points. Only whole points from 0 to 100 |
| Original estimate | The estimate, on a team that estimates in hours |
| Comments | Comments, each led by a line that says it was imported, who wrote it and when |
| Links | {{ui:modules.pm.import.jira.link.BLOCKS}} or {{ui:modules.pm.import.jira.link.RELATES}}, as you chose for each link type. Both issues must be in the import |
| Attachments | Attachments, within your workspace's file limits. Each is checked for malware before anybody can open it |
| History | Shown under {{ui:modules.pm.workItems.imported.heading}} in the item's {{ui:modules.pm.workItems.detail.activity}} |

## What does not come over

The import's page names all of it before you start, under **{{ui:modules.pm.import.left.heading}}**.

**Counted,** after the check:

- work logs;
- votes;
- the reporter and the watchers of an issue;
- affected versions and the environment field;
- custom fields, each by its name with the number of issues that have a value in it. Story points, sprint and start date do come over;
- the comments of an issue past its first 1,000;
- links of the types you set to {{ui:modules.pm.import.jira.link.ignore}};
- an estimate in a unit the team does not use: hours on a team that estimates in points, points on a team that estimates in hours, either on a team that does not estimate;
- values of fields that your work item type does not show.

**Never read, so not counted.** Note these down in Jira before you leave it if you need them:

- boards and the order of the backlog, and sprints and versions that no issue names;
- web links, branches and pull requests;
- resolutions, remaining estimates and security levels;
- filters, dashboards, workflows, automation rules and permissions.

**Refused,** each with its reason and a count: an attachment larger than your workspace allows, a link to an issue outside the import, an issue whose start date is after its due date, and so on. Click **{{ui:modules.pm.import.jira.say.downloadRefused}}** after the import for the list as a CSV file.

## What happens next

- Open the project from **{{ui:modules.pm.nav.projects}}**. Nobody was sent an email or a notification for the imported items.
- Work that was done in Jira is not counted as done here on the day of the import. {{ui:modules.pm.nav.analytics}} treats an imported item as one that arrived.
- If people go on working in Jira for a while, open the import and click **{{ui:modules.pm.import.importAgain}}**. It adds what is new and updates the title, description, priority and dates of the items nobody has changed here. An item that somebody edited here is left as it is and counted as {{ui:modules.pm.import.outcome.KEPT_EDITED}}.
- To take the import back, click **{{ui:modules.pm.import.undo}}** within 30 days and type the project's key prefix. It deletes the items nobody has worked on since, and the project too if nothing is left in it. An item that somebody changed, commented on, linked or recorded time on stays.
- To try another mapping, undo the import, then click **{{ui:modules.pm.import.importAgain}}** and change what was wrong. The project is made again as the new mapping says, with the same keys when you use the same key prefix. Items that stayed after the undo are not made twice.
- When you are done, click **{{ui:modules.pm.import.sources.remove}}** on the connected site. This destroys the token here. Revoke it in your Atlassian account as well.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.import.sources.refused}} | The token was revoked or has expired, or the account lost access | Create a new token and click **{{ui:modules.pm.import.sources.connectAgain}}** |
| {{ui:modules.pm.import.sources.closed}} | Imports from Jira are switched off here | Ask whoever runs your Inflect installation, or import a CSV file |
| A message that open items miss a required field | One of your work item types requires a field that Jira left empty | Set a default for it, or change the type, save the mapping and check again |
| **Confirm who each person of the file is first.** | Some people have no decision yet | Go through {{ui:modules.pm.import.peopleHeading}}, click **{{ui:modules.pm.import.savePeople}}** and check again |
| A message that the key prefix is or was used | A prefix is never given to a second project. Only the same Jira project, imported again after an undo, gets its own prefix back | Choose another prefix, or use **{{ui:modules.pm.import.importAgain}}** on the earlier import |
| A message that an earlier import already made this project here | The project from that import is still here, with another team or key prefix | Choose its team and its prefix to go on with it, or undo that import first |
| {{ui:modules.pm.import.code.IMPORT_SCOPE_TOO_LARGE}} | The project holds more than 100,000 issues | Import it in parts, each with its own {{ui:modules.pm.import.sources.jql}} |

The [{{ui:modules.pm.import.title}}](../../guide/projects-settings/import.md) and [one import](../../guide/projects-settings/import-detail.md) guides explain every part of the two pages.
