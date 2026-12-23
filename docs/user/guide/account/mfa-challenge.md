---
route: /t/[tenantSlug]/auth/mfa
---

# {{ui:mfa.verifyTitle}}

Every time you sign in, with a password, Google, Microsoft or single sign-on, this page asks for your second step: the six-digit code from your authenticator app, or your passkey. You reach your workspace only after giving it.

## Where to find it

You do not open this page yourself. You are sent here after signing in, before the workspace opens. You are asked once per sign-in, and a sign-in lasts up to 30 days. If you belong to more than one workspace, another one may ask for the second step you set up there the first time you open it.

## Who can use it

Everyone signing in, whatever their role.

## What you see

While the page checks whether you have set up MFA, it shows **{{ui:mfa.checking}}**. Then: **{{ui:mfa.verifyTitle}}**, the line **{{ui:mfa.verifyBody}}**, the **{{ui:mfa.codeLabel}}** box and **{{ui:mfa.continueBtn}}**. If you have a passkey, the page shows **{{ui:mfa.usePasskey}}**, above the code box when you have both and alone when you have no authenticator app. Below it: {{ui:mfa.cantAccess}} At the bottom, **{{ui:mfa.switchAccount}}** signs you out so you can sign in as someone else.

If you have not set up MFA for this workspace yet, the page shows **{{ui:mfa.enrollRequiredTitle}}** instead, with {{ui:mfa.enrollRequiredBody}}

## What you can do

### Enter your code

1. Open your authenticator app and find the entry for this workspace.
2. Type the six digits. **{{ui:mfa.continueBtn}}** turns on when all six are entered; pressing Enter works too.
3. The workspace opens at the page you were going to, or at its dashboard when that page is not one in Inflect.

### Use your passkey

1. Click **{{ui:mfa.usePasskey}}**.
2. Confirm with your fingerprint, face, screen lock or security key when your browser asks. The page you were going to opens.

### Set up MFA first

When the page shows **{{ui:mfa.enrollRequiredTitle}}**, click **{{ui:mfa.setUpMfa}}**. The [{{ui:mfa.pageTitle}}](mfa.md) page walks you through it, and then opens the page you were going to.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:mfa.invalidCodeFormat}} | The code is not six digits | Enter the six digits from your app |
| {{ui:mfa.invalidCode}} | The code was wrong or had expired. Codes change every 30 seconds | Enter the code your app shows now |
| "Too many attempts. Try again in …" with a number of seconds | After five tries for this workspace in 15 minutes, or ten failed ones in an hour across all your workspaces, codes and passkeys are refused for up to 30 minutes. The wait comes from the server, so reloading the page does not shorten it | Wait for the time shown, then try again |
| {{ui:mfa.verifyFailed}} | Your answer could not be checked | Try again |
| {{ui:mfa.passkeyCancelled}} | The browser's window was closed, or it timed out | Try again and confirm on your device |
| {{ui:mfa.passkeyFailed}} | The passkey was not accepted | Try again, or enter a code if you also have an authenticator app |
| {{ui:mfa.passkeyElsewhereTitle}} | You signed in on another address than the one where you made your passkey, and have no authenticator app | Click the button to go to that address, and sign in there |
| A note that the page could not check whether you have set up MFA | The check failed, so the code box is shown in case you have | Enter your code, or follow the link to set up MFA first |

If you have lost the phone with your authenticator app and have no passkey, ask an Owner or Admin of the workspace to reset your MFA on the [{{ui:admin.members.title}}](../admin/members.md) page. Only an Owner can reset an Owner's or an AI admin's. You get an email when it is reset, and the next time you sign in you set up an authenticator app or a passkey again.

## Related

- [{{ui:mfa.pageTitle}}](mfa.md), where you set up your authenticator app and your passkeys.
- [Sign in](sign-in.md), the step before this one.
