# Move from Asana, or from any CSV file

Bring tasks into {{ui:modules.names.PM}}, the project module, from a CSV file. Asana, a spreadsheet and most trackers can save one. You upload the file, say what each column becomes, and check the result before anything is written. An import can be undone for 30 days.

There is no direct connection to Asana. For Jira Cloud and Linear there is, and it brings more: see [Move from Jira](move-from-jira.md) and [Move from Linear](move-from-linear.md).

## Before you start

- You need the {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} role in {{ui:modules.names.PM}}. An import is made by a signed-in person, never by an API key or an agent.
- Whoever runs your Inflect installation switches imports on. If the {{ui:modules.pm.import.title}} page says {{ui:modules.pm.import.closed}}, ask them.
- Decide which team the tasks belong to. An import makes no states, work item types or custom fields of its own, so add the ones you want first, under {{ui:modules.pm.settings.nav.teams}} and {{ui:modules.pm.settings.nav.workItemTypes}} in the module's settings.
- Invite the people whose work you are moving. The import matches a person only to somebody who is already a member of the workspace, and it invites nobody.

### Get the file ready

- **From Asana**, open the project, open the menu beside its name, and export it as CSV. Export one project at a time.
- The file needs one header row, with a name in every column, and one row for each task.
- It may hold 10 MB, 100,000 rows and 1,000 columns. Split a larger file by rows, with the header in each part.
- Commas, semicolons and tabs all work as separators. Save it as UTF-8 if you can. UTF-16 and Windows-1251 are read too.
- Dates are safest as `2026-03-04`. `04.03.2026` and `2026/03/04` are read as well. A date such as `03/04/2026` is refused, because nobody can tell the day from the month.
- Labels in one cell are separated by commas.
- For sub-tasks, a row names its parent in a column of its own: by the parent's id or key, or by its title when only one other row has that title. Where several rows share it, the sub-task comes without a parent, and the check counts it.

## Steps

1. On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.import.title}} card, click **{{ui:modules.pm.settings.sections.import.open}}**.
2. Click **{{ui:modules.pm.import.csvImport}}** and choose the file. The import's own page opens.
3. Under **{{ui:modules.pm.import.fileHeading}}**, look at how the file was read: its rows, its columns, its encoding and its separator. If letters look wrong in the values below, save the file as UTF-8 and upload it again.
4. Under **{{ui:modules.pm.import.target}}**, choose **{{ui:modules.pm.import.targetNew}}** and give it a team, a name and a key prefix, or choose **{{ui:modules.pm.import.targetExisting}}**. Custom fields can be filled only in an existing project.
5. Under **{{ui:modules.pm.import.columns}}**, choose what each column becomes. A value from the file stands beside each. The columns of an Asana, Jira or Linear export are filled in for you: look them over. One column must be the **{{ui:modules.pm.import.column.title}}**. A column you leave at **{{ui:modules.pm.import.column.ignore}}** does not come over.
6. For a status, type or priority column, choose what each of its values becomes. Values with the same name as yours are filled in. A column with more than 50 different values has no such list.
7. Choose the **{{ui:modules.pm.import.defaultType}}**, and fill in **{{ui:modules.pm.import.defaults}}** if a type requires a due date, a start date or a priority that the file may leave empty.
8. Click **{{ui:modules.pm.import.saveMapping}}**, then **{{ui:modules.pm.import.checkFile}}**. Nothing is written yet.
9. Under **{{ui:modules.pm.import.peopleHeading}}**, choose who each person in the file is, or **{{ui:modules.pm.import.nobody}}**. Click **{{ui:modules.pm.import.savePeople}}**, then **{{ui:modules.pm.import.checkFile}}** again.
10. Read **{{ui:modules.pm.import.checkHeading}}**: how many of each kind it will create, which rows it will refuse and why, and, under **{{ui:modules.pm.import.left.heading}}**, the columns that stay behind and how many rows fill them in.
11. Click **{{ui:modules.pm.import.import}}**. When it ends, you get one notification in the {{ui:modules.pm.nav.inbox}}.

## What each Asana column becomes

Inflect fills in these choices when it sees an Asana export. Change the ones that do not fit.

| Asana's column | Becomes |
| --- | --- |
| Task ID | **{{ui:modules.pm.import.column.sourceId}}**. It lets a later import find the same task again |
| Name | **{{ui:modules.pm.import.column.title}}** |
| Notes | **{{ui:modules.pm.import.column.description}}** |
| Section/Column | **{{ui:modules.pm.import.column.status}}**. If your sections are not stages of work, choose **{{ui:modules.pm.import.column.labels}}** instead |
| Assignee Email | **{{ui:modules.pm.import.column.assignee}}**. The column with the name stays at **{{ui:modules.pm.import.column.ignore}}**: only one column can be the assignee, and an address is what matches a member |
| Tags | **{{ui:modules.pm.import.column.labels}}** |
| Start Date and Due Date | **{{ui:modules.pm.import.column.startDate}}** and **{{ui:modules.pm.import.column.dueDate}}** |
| Created At and Completed At | **{{ui:modules.pm.import.column.createdAt}}** and **{{ui:modules.pm.import.column.completedAt}}** |
| Parent task | **{{ui:modules.pm.import.column.parent}}**. Asana writes the parent's title there, so a sub-task finds its parent when no other task has the same title. For the rest, put the parent's Task ID in this column before you upload the file |
| A field you made yourself | **{{ui:modules.pm.import.column.ignore}}**, until you choose a label, a priority or a custom field of an existing project |
| Last Modified, Projects, and the two dependency columns | **{{ui:modules.pm.import.column.ignore}}**. The check counts how many tasks have dependencies, so that you can draw them again |

Without a status column, every task takes the team's default state, finished ones too. To have finished tasks arrive as finished, add a column such as `Status` to the file, with `Done` in the rows that have a completed date, and choose it as the **{{ui:modules.pm.import.column.status}}**.

## Files from Jira and Linear

- **Jira** writes an original estimate in seconds: three days and four hours are `100800`. Inflect sees that the file is Jira's and chooses **{{ui:modules.pm.import.column.estimateSeconds}}** for that column, which a team that estimates in hours gets as hours. A team that estimates in points takes the column Story Points.
- **Linear** puts the issue's key in the column ID. Choose **{{ui:modules.pm.import.column.sourceKey}}** for it, and use the team's key as the prefix, to keep the keys. Choose **{{ui:modules.pm.import.column.parent}}** for Parent issue.

## What does not come over

A CSV file holds one line of text for each task, so these cannot come with it: attachments, history, dependencies and other relations, followers, reactions, and the project's own description, updates and views. Comments come only if the file has them in a column.

The import counts what it refuses and, column by column, how many rows have a value in a column you left at **{{ui:modules.pm.import.column.ignore}}**. It cannot count what was never in the file.

A row is refused, with its line and the reason, when it has no title, a date or an estimate that cannot be read, a start date after its due date, or the same id as an earlier row. The rest of the file is imported. A parent that is not in the file does not stop its sub-task: it comes without a parent, and the check says so.

## What happens next

- Open the project from **{{ui:modules.pm.nav.projects}}**. Nobody was sent an email or a notification for the imported items.
- Click **{{ui:modules.pm.import.downloadRefused}}** for a CSV file of the rows that were refused, each with its line and the reason in the first two columns. Mend the rows, delete those two columns, and bring the file in with **{{ui:modules.pm.import.importAgain}}**.
- **{{ui:modules.pm.import.importAgain}}** takes a newer export of the same project. It adds the new rows and updates the title, description, priority and dates of the items nobody has changed here. An item that somebody edited here is left as it is and counted as {{ui:modules.pm.import.outcome.KEPT_EDITED}}. A row is known again by its **{{ui:modules.pm.import.column.sourceId}}** or **{{ui:modules.pm.import.column.sourceKey}}**. In a file with neither, a row that changed comes in as a second item.
- To take the import back, click **{{ui:modules.pm.import.undo}}** within 30 days and type the project's key prefix. It deletes the items nobody has worked on since, and the project too if nothing is left in it. An item that somebody changed, commented on, linked or recorded time on stays.
- To try another mapping, undo the import, then click **{{ui:modules.pm.import.importAgain}}**, choose the same file and change what was wrong. The items are made again as the new mapping says, with the same keys when you use the same key prefix. Items that stayed after the undo are not made twice.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.import.uploadFailed}} | The file is over 10 MB, has no rows, has a column without a name, or could not be read | Read the message beside it, mend the file and choose it again |
| {{ui:modules.pm.import.mappingInvalid}} | No column is the title, or two columns are the same thing | Choose exactly one title column, then save again |
| {{ui:modules.pm.import.code.DATE_INVALID}} | The date is written in a way with more than one meaning | Format the column as year-month-day in the spreadsheet and upload the file again |
| **Confirm who each person of the file is first.** | Some people have no decision yet | Go through {{ui:modules.pm.import.peopleHeading}}, click **{{ui:modules.pm.import.savePeople}}** and check again |
| A message that the key prefix is or was used | A prefix is never given to a second project. Only the same file, imported again after an undo, gets its own prefix back | Choose another prefix, or use **{{ui:modules.pm.import.importAgain}}** on the earlier import |
| A message that an earlier import already made this project here | The project from that import is still here, with another team or key prefix | Choose its team and its prefix to go on with it, or undo that import first |
| A message that another import is in progress | A workspace runs one import at a time | Wait for it to end, or cancel it if nobody needs it |

The [{{ui:modules.pm.import.title}}](../../guide/projects-settings/import.md) and [one import](../../guide/projects-settings/import-detail.md) guides explain every part of the two pages.
