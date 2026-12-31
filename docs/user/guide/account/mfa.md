---
route: /t/[tenantSlug]/security/mfa
---

# {{ui:mfa.pageTitle}}

The {{ui:mfa.pageTitle}} page is where you set up a second step for signing in to a workspace: a six-digit code from an authenticator app on your phone, or a passkey, which uses your fingerprint, face or screen lock. It is asked for each time you sign in, whether with a password, Google, Microsoft or single sign-on. Multi-factor authentication is set up for one workspace at a time.

## Where to find it

Open the workspace you want to protect, click your picture or initials at the top right of the page, and click **{{ui:nav.multiFactorAuth}}**. If you have not set it up, you are sent here when you sign in.

## Who can use it

Everyone, for their own sign-in: Owner, Admin, Editor, Reader, Auditor and AI admin. Every sign-in needs it. Whether a workspace also asks for a second step of its own is an Owner's or Admin's choice on the workspace's security settings; see [{{ui:admin.security.title}}](../admin/security.md).

## What it is for

A password alone can be guessed, reused or stolen. With MFA, someone who has your password still cannot sign in without your phone or your passkey.

## What you see

**{{ui:mfa.statusTitle}}.** The card shows the workspace's policy after **{{ui:mfa.tenantPolicy}}**:

| Policy | Meaning |
| --- | --- |
| {{ui:admin.security.policy.DISABLED.label}} | The workspace asks for nothing more than the one second step every sign-in needs |
| {{ui:admin.security.policy.OPTIONAL.label}} | If you have set MFA up in this workspace, it asks for it here too |
| {{ui:admin.security.policy.REQUIRED.label}} | Everyone must set MFA up in this workspace, and it asks for it here |

Sign-in asks for the second step you set up in the first workspace you joined. The policy matters for the others.

Beside it, whether you are **{{ui:mfa.enrolled}}** or **{{ui:mfa.notEnrolled}}**, and, for an authenticator app, since when. When signing in needs MFA here and you have not set it up, the card also says **{{ui:mfa.orgRequires}}**

Under it are **{{ui:mfa.setUpApp}}**, or **{{ui:mfa.removeApp}}** once you have one, and **{{ui:mfa.addPasskey}}**. The passkey button is missing when your browser does not support passkeys.

**{{ui:mfa.passkeysTitle}}.** Shown once you have a passkey. Each line says when it was added and last used, and whether it is **{{ui:mfa.passkeySynced}}** or **{{ui:mfa.passkeyDeviceOnly}}**. One made on another address of the app also names that address, because a passkey works only where it was made.

## What you can do

### Set up an authenticator app

Click **{{ui:mfa.setUpApp}}**. The **{{ui:mfa.setUpAuthTitle}}** panel shows a QR code and a **{{ui:mfa.setupKey}}**. Scan the code with your authenticator app, or type the key into it, then type the six-digit code the app shows and click **{{ui:mfa.verifyEnable}}**. The message **{{ui:mfa.enrolledSuccess}}** confirms it, or, if you came here while signing in, the page you were going to opens. Step-by-step instructions are in [Turn on multi-factor authentication](../../how-to/set-up/turn-on-multi-factor-authentication.md).

The QR code and key are shown only while you set up. **{{ui:mfa.cancelEnrollment}}** stops without enabling anything.

### Add a passkey

Click **{{ui:mfa.addPasskey}}**, choose where your browser should keep it, and confirm with your fingerprint, face, screen lock or security key. The message **{{ui:mfa.passkeyAdded}}** confirms it. You can have up to ten in a workspace, beside an authenticator app or instead of one, and any of them signs you in.

### Add a passkey on your phone

This works in every browser, also where the browser itself asks for a security key.

1. Click **{{ui:mfa.phonePasskey.use}}**. A QR code appears.
2. Open your phone's camera, point it at the code and follow the link.
3. On the phone, click **{{ui:mfa.phonePasskey.enrollGo}}** and confirm with your fingerprint, face or screen lock. The phone shows a six-digit number.
4. Type it under **{{ui:mfa.phonePasskey.numberLabel}}** on the computer and click **{{ui:mfa.phonePasskey.confirm}}**. The passkey is added only now.

Never give the number to anybody else.

### Remove an authenticator app or a passkey

Click **{{ui:mfa.removeApp}}** and confirm **{{ui:mfa.removeAppConfirmTitle}}**, or click **{{ui:mfa.removePasskey}}** beside a passkey and confirm **{{ui:mfa.removePasskeyConfirmTitle}}** Delete the passkey from your device or password manager as well: removing it here does not.

When the workspace's policy is {{ui:admin.security.policy.REQUIRED.label}}, your last one cannot be removed; add another first. Otherwise you can remove it, and you are asked to set one up again at your next sign-in to the first workspace you joined.

Once you have an authenticator app or a passkey here, adding or removing one needs you to have used it since you signed in. If you have not, the page says so and offers **{{ui:mfa.enterCodeFirst}}**; enter the code your app shows or use your passkey, then try again.

## What happens next

- Finishing the set-up counts for the session you are in. You are asked again at your next sign-in, and a sign-in lasts up to 30 days.
- Setting up an authenticator app, adding a passkey and removing either are recorded in the workspace's audit log, naming whose it was. A removal by an Owner or Admin for somebody else is recorded as such.
- If you lose your phone and have no other second step, ask an Owner or Admin of the workspace to reset your MFA. A reset removes your authenticator app and all your passkeys in that workspace, and you set one up again at your next sign-in.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:mfa.loadingTitle}}** | The page is loading | Wait a moment |
| **{{ui:mfa.loadFailed}}**, or the reason the server gave | Your MFA status did not load or was refused | Reload the page, or follow the reason given |
| **{{ui:mfa.invalidCodeFormat}}** | The code is not six digits | Type the six digits the app shows |
| **{{ui:mfa.invalidCodeRetry}}**, or the reason the server gave | The code was wrong or has expired | Type the code that shows now; codes change every 30 seconds |
| **{{ui:mfa.startFailed}}** | Setup could not start | Try again |
| **{{ui:mfa.enterCodeFirst}}** beside a message | You already have a second step here and have not used it since you signed in | Click it, enter the code or use your passkey, and try again |
| **{{ui:mfa.passkeyCancelled}}** | The browser's window was closed, or it timed out | Try again and confirm on your device |
| {{ui:mfa.phonePasskey.refused.NOT_YET}} | You typed a number before the phone finished | Use the passkey on the phone, then type the number it shows |
| {{ui:mfa.phonePasskey.refused.WRONG_NUMBER}} | The number differs from the one on your phone | Type it again. After five tries you need a new code |
| {{ui:mfa.phonePasskey.refused.START_AGAIN}} | Five minutes or five tries have passed, or a newer code was shown elsewhere | Click **{{ui:mfa.phonePasskey.newCode}}** and scan it |
| **{{ui:mfa.passkeyAlreadyAdded}}** | You added a passkey on this device before | Use that one, or add one on another device |
| **{{ui:mfa.passkeyFailed}}** | The passkey could not be confirmed | Try again |
| **{{ui:mfa.passkeyRemoveFailed}}**, or the reason the server gave | The passkey was not removed | Follow the reason given |
| **{{ui:mfa.removeFailed}}**, or the reason the server gave | The authenticator app was not removed | Follow the reason given |

## Related

- [Turn on multi-factor authentication](../../how-to/set-up/turn-on-multi-factor-authentication.md), the step-by-step version, including how to make a workspace ask for its own code.
- [{{ui:account.security.securityTitle}}](account-security.md), to change your password.
