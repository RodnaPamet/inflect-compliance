---
route: /passkey
---

# {{ui:mfa.phonePasskey.pageChallenge}}

This page opens on your phone when you scan the QR code that Inflect shows on your computer. It adds a passkey kept on the phone, or uses one to finish signing in on the computer.

## Where to find it

Click **{{ui:mfa.phonePasskey.use}}** on the [{{ui:mfa.pageTitle}}](mfa.md) page or on [the sign-in page that asks for your second step](mfa-challenge.md), and scan the code. You do not need to be signed in on the phone.

## Who can use it

Whoever holds a code that is still valid. A code works once, for five minutes, and only the newest one works.

## What it is for

Using the passkey on your phone from a computer whose browser cannot reach it.

## What you see

Whose account and workspace the code is for, and **{{ui:mfa.phonePasskey.enrollGo}}** or **{{ui:mfa.phonePasskey.challengeGo}}**. After you confirm, **{{ui:mfa.phonePasskey.doneTitle}}** and a six-digit number.

## What you can do

### Finish on your computer

1. Check that the email address and the workspace are yours.
2. Click the button and confirm with your fingerprint, face or screen lock.
3. Type the number on the computer.

## What happens next

Nothing is added and nobody is signed in until the number is typed on the computer that showed the code. Never give the number to anybody: somebody who has your password could send you a code of theirs.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:mfa.phonePasskey.overTitle}}** | The code is older than five minutes, has been used, or a newer one was shown | Show a new code on your computer and scan it |
| **{{ui:mfa.phonePasskey.browserWithout}}** | The page opened inside another app, or in a browser without passkeys | Open the link in the phone's own browser |
| **{{ui:mfa.phonePasskey.openFailed}}** | The phone could not reach Inflect | Check the connection and click **{{ui:mfa.phonePasskey.tryAgain}}** |
| **{{ui:mfa.phonePasskey.failed.cancelled}}** | The phone's window was closed | Click the button again |

## Related

- [{{ui:mfa.pageTitle}}](mfa.md), where you add and remove passkeys.
