---
route: /pm-forms/[publicId]
---

# A public request form

This page lets somebody outside the workspace ask one of its projects for something. It needs no account.

## Where to find it

Open the link you were given. A member of the workspace copies it from the module's [intake settings](../projects-settings/intake.md).

## Who can use it

| Action | Who |
| --- | --- |
| Send a request | Anyone with the link |
| Make the form, get its link, close it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} of {{ui:modules.names.PM}} |

A public form works only where whoever runs the Inflect installation has switched public forms on.

## What it is for

Use it for customers, tenants or suppliers who should not have an account and still need a way to report something.

## What you see

The form's name, its introduction, a title, a description, the questions of the project, and, if the form asks for them, your name and email address. The page does not say whose workspace it is, unless the form's own text does.

## What you can do

1. Fill in the form. A star marks a question you must answer.
2. If you want to hear what happens, give your address and tick **{{ui:modules.pm.intake.form.wantsUpdates}}**.
3. Click **{{ui:modules.pm.intake.form.send}}**.

## What happens next

You see a short reference. Keep it, so that you can name your request later. If you asked for updates, you get an email with a link to [confirm your address](confirm-address.md), unless you did so for this form before. After that you hear once whether the request was accepted, declined or found to be a duplicate.

In the workspace, the request waits in [{{ui:modules.pm.nav.intake}}](intake.md).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.intake.publicForm.reload}} | The page was open for more than a day | Copy your text, reload the page and send it again |
| {{ui:modules.pm.intake.publicForm.resting}} | The form has taken as many requests as it can in a day | Come back tomorrow |
| {{ui:modules.pm.intake.publicForm.refused}} | An answer does not fit its question | Check your answers |
| Page not found | The form was closed, or the link is incomplete | Ask whoever gave you the link |

## Related

- [Confirm an address](confirm-address.md)
- [One form](form.md)
