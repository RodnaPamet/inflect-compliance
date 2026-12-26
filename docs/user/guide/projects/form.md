---
route: /t/[tenantSlug]/pm/forms/[formId]
---

# One form

This page is a project's request form. You fill it in and send it to the project.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.forms}}**, then the form's name. A colleague can also send you its address.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Send a request | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

You need to be able to see the project.

## What it is for

Use it to ask for work in a way the project's team can decide on without asking you again.

## What you see

The form's name and its project, an introduction if the form has one, a title, a description, and the questions the project added. A star marks a question you must answer.

## What you can do

1. Give a **{{ui:modules.pm.intake.form.title}}** that says what you want, in at most 200 characters.
2. Explain it under **{{ui:modules.pm.intake.form.body}}**, and answer the questions.
3. Click **{{ui:modules.pm.intake.form.send}}**.

## What happens next

The page thanks you and shows a short reference you can quote. **{{ui:modules.pm.intake.form.another}}** gives you an empty form again.

The people who look after the project's requests are told. If they accept yours, it becomes a work item that you watch, so you hear when it changes.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.intake.form.refusal.required}} | A question with a star has no answer | Answer it and send again |
| {{ui:modules.pm.intake.form.refusal.url}} | The link is not a complete address | Copy the whole address from your browser |
| {{ui:modules.pm.intake.form.failed}} | The request was not sent. What you wrote is still in the form | Send it again |
| Page not found | The form was closed, or you may not see its project | Choose another under {{ui:modules.pm.nav.forms}}, or ask who gave you the address |

## Related

- [{{ui:modules.pm.nav.forms}}](forms.md)
- [{{ui:modules.pm.nav.inbox}}](inbox.md)
