---
route: /pm-forms/confirm/[token]
---

# {{ui:modules.pm.intake.publicConfirm.heading}}

This page confirms that an email address belongs to the person who sent a request through a [public form](public-form.md).

## Where to find it

Click the link in the email you got after you sent the request.

## Who can use it

| Action | Who |
| --- | --- |
| Confirm the address | The person who got the email |

## What it is for

Anybody can type any address into a form. Inflect therefore writes to an address about a request only after somebody who reads its mail has agreed.

## What you see

One sentence and one button. The page does not repeat your request.

## What you can do

Click **{{ui:modules.pm.intake.publicConfirm.button}}**. Opening the page alone confirms nothing.

If you did not send a request, close the page. You get no more emails about it.

## What happens next

You hear once by email whether the request was accepted, declined or found to be a duplicate.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.intake.publicConfirm.invalid}} | The link is old, or part of it is missing | Send the request again if it still matters |
| {{ui:modules.pm.intake.publicConfirm.failed}} | Something went wrong on the way | Click the button again |

## Related

- [A public request form](public-form.md)
