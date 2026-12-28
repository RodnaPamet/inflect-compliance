---
route: /t/[tenantSlug]/admin/pm/firms
---

# {{ui:modules.pm.firms.title}}

This page holds the firms that people of your workspace come from: a customer, a supplier, a contractor. All projects share them. A firm stands beside a person's name, and a work item can wait on one.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.firms.title}} card, click **{{ui:modules.pm.settings.sections.firms.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the page, add a firm, change its name, retire it, and say who is from it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Read the names of firms beside people, and say that a work item waits on one | The same, and {{ui:admin.members.moduleRole.roles.MEMBER}} |

A guest reads the firm of the people they see, and that a work item waits on a firm. They never get this list.

## What it is for

Use it when people of other companies work with you. Two people called Maria are told apart by the firm beside their name. And when everybody waits for the architect's office, the work item can say so, whoever answers there.

Being from a firm gives nobody access to anything. Which projects a [guest](guests.md) sees is said on [each project's own page](../projects/project-people.md).

## What you see

Each firm with its name and the people who are from it. A retired one is marked **{{ui:modules.pm.firms.retired}}**. A person is from one firm or from none.

A guest is named here only if they are in a project that you see.

## What you can do

- **Add a firm.** Click **{{ui:modules.pm.firms.create.action}}**. You can also type a new name while you [invite a guest](../../how-to/projects/invite-a-guest-to-a-project.md). A workspace can hold 500.
- **Say who is from it.** Click **{{ui:modules.pm.firms.people.action}}**, then choose somebody under **{{ui:modules.pm.firms.people.add}}**. Colleagues can be from a firm too. To move somebody from one firm to another, take them out of the first.
- **Correct a name.** The new name shows on past work too.
- **Retire a firm** that you no longer work with. It is offered nowhere new. Its people stay from it, and work that waits on it goes on waiting. **{{ui:modules.pm.firms.bringBack.action}}** makes it available again.

A firm is never deleted, so that the history of old work can still name it.

## What happens next

The name shows at once beside the person: among the people of a project, on the [members page](../admin/members.md), and wherever somebody chooses a person for a work item.

Every change is in the audit log, which does not repeat the firm's name.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.firms.empty}} | The workspace has no firm | Add one when somebody of another company joins you |
| The workspace has a firm with this name already. | Capital letters and spaces make no difference | Use the one there is |
| The workspace has a retired firm with this name. | Somebody worked with it before | Bring it back |
| {{ui:modules.pm.firms.people.everybody}} | Nobody is left to choose | Take the person out of the firm they are from |

## Related

- [Guests](guests.md)
- [What a work item waits on](../projects/work-item-detail.md)
- [Work items](../projects/work-items.md), to see what waits on each firm
