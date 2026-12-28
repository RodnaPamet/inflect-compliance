---
route: /t/[tenantSlug]/pm/intake
---

# {{ui:modules.pm.nav.intake}}

{{ui:modules.pm.nav.intake}} is where requests wait until somebody decides whether they become work.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.intake}}**. A notification about a new request opens the [intake of its project](project-intake.md).

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the requests | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Accept, decline, merge, snooze, move and reopen | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Block a sender | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

A {{ui:admin.members.moduleRole.roles.VIEWER}} does not see this page, but can [send a request](forms.md).

## What it is for

Use it to keep other people's wishes apart from work your team has agreed to do. A request is not a work item: it has no key, no assignee and no place in a cycle until somebody accepts it.

## What you see

**Four lists:** {{ui:modules.pm.intake.views.new}}, {{ui:modules.pm.intake.views.snoozed}}, {{ui:modules.pm.intake.views.spam}} and {{ui:modules.pm.intake.views.decided}}. Each request shows its title, its project, the form it came through and its date.

**The selected request,** with who sent it, how it came, the text and the answers to the form's questions. A request can come through a form for members. If whoever runs your Inflect installation has switched them on, it can also come through a [public form](public-form.md) or by email; then you see the address, whether it was verified, and whether the sender wants updates.

**{{ui:modules.pm.intake.similar.title}},** below the buttons, when there is something to show: up to five work items and open requests that look like this one, each with the reason. Nothing is merged for you.

## What you can do

**{{ui:modules.pm.intake.actions.accept}}.** Choose the project, the type, the status and, if you like, the priority and the assignee. Fields the type requires are asked for too. The request becomes a work item, and a member who sent it watches the item.

**{{ui:modules.pm.intake.suggest.button}}.** This button is under the others only where AI drafts have been switched on in your Inflect installation and for your workspace.

1. Click **{{ui:modules.pm.intake.suggest.button}}**. An AI model reads the request. This can take up to two minutes, and you can go on reading meanwhile.
2. The dialog of **{{ui:modules.pm.intake.actions.accept}}** opens with a project, a type, labels and a priority filled in from your workspace's own lists. Under each is a line that says why. A field the model had no reason for looks as it always does.
3. Check it and change what you like. Then accept as usual. Nothing is saved before that, and closing the dialog leaves the request as it was.

The model never suggests an assignee. It gets the words of the request without the sender's name and email address, and no attachments.

**{{ui:modules.pm.intake.actions.decline}}.** Choose a reason: {{ui:modules.pm.intake.reason.NOT_PLANNED}}, {{ui:modules.pm.intake.reason.OUT_OF_SCOPE}}, {{ui:modules.pm.intake.reason.SPAM}} or {{ui:modules.pm.intake.reason.OTHER}}. **{{ui:modules.pm.intake.decline.explanation}}** is what the sender may read. **{{ui:modules.pm.intake.decline.remark}}** is for the people who decide requests. For spam with a sender's address, an Owner or Admin can also tick **{{ui:modules.pm.intake.decline.blockSender}}**.

**{{ui:modules.pm.intake.actions.merge}}.** Use this for a duplicate. Give the key of the work item it repeats, or choose another open request. **{{ui:modules.pm.intake.similar.merge}}** beside a similar one fills it in for you.

**{{ui:modules.pm.intake.actions.snooze}}.** Choose the day it should come back to {{ui:modules.pm.intake.views.new}}.

**{{ui:modules.pm.intake.actions.move}}.** Send it to another project that takes requests. If the move changes who sees the request, because one of the projects is private, you are told who loses it and confirm once more.

**{{ui:modules.pm.intake.actions.reopen}}.** Bring a snoozed, declined or merged request back to {{ui:modules.pm.intake.views.new}}. An accepted one stays accepted: change or cancel its work item instead.

## What happens next

When you decide a request, the next one is selected. Somebody outside the workspace hears of the decision only if they confirmed their address or wrote from one that could be verified, and the email never repeats what they wrote. When a snoozed request comes back, whoever snoozed it is told.

A decided request is deleted 90 days after the decision, and spam after 7 days. The work item it became stays.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.intake.empty.new}} | Nothing waits for a decision | Nothing. New requests appear here |
| {{ui:modules.pm.intake.merge.notFound}} | The key is wrong, or you may not see that item | Check the key |
| {{ui:modules.pm.intake.toast.failed}} | The change was not made, for example because a colleague decided the request first | Reload the page and look at it again |
| {{ui:modules.pm.intake.suggest.readsAsOrder}} | Requests come from outside, and some texts read like an order to a model. Such a text is never sent | Read the request and accept it by hand |
| {{ui:modules.pm.intake.suggest.holdsSecret}} | Somebody wrote what looks like a password or an access key in the request. Such a text is never sent | Read the request and accept it by hand. If the password is a real one, have it changed |
| {{ui:modules.pm.modelQuestion.usedUp}} | A workspace gets a set number of AI answers a day | Accept by hand, or try tomorrow |
| No **{{ui:modules.pm.intake.actions.accept}}** button | The request is already decided | Look under {{ui:modules.pm.intake.views.decided}} |

## Related

- [{{ui:modules.pm.nav.forms}}](forms.md)
- [One project's intake](project-intake.md)
- [One work item](work-item-detail.md)
