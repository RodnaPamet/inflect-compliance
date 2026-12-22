# Turn on multi-factor authentication

Multi-factor authentication (MFA) asks for a second step each time you sign in: a six-digit code from an authenticator app, or a passkey, which uses your fingerprint, face or screen lock. It is asked whether you use a password, Google, Microsoft or single sign-on. Everyone needs it: the first time you sign in, you are asked to set it up. You are asked once per sign-in, and a sign-in lasts up to 30 days. An Owner or Admin can also make a workspace ask for a second step of its own.

## Set it up for your account

### Before you start

- Any role can do this: Owner, Admin, Editor, Reader, Auditor or AI admin.
- For codes, install an authenticator app on your phone, such as Microsoft Authenticator, Google Authenticator, Authy or 1Password.
- For a passkey, you need a computer or phone with a fingerprint reader, face unlock or screen lock, or a security key. You can set up both, and then use either.
- MFA is set up for one workspace at a time. If you belong to several workspaces, sign-in asks for the second step you set up in the first one you joined. Another workspace asks for its own only if its policy says so.

### With an authenticator app

1. Open the {{ui:mfa.pageTitle}} page:
    - If you have not set it up yet, sign in. On the {{ui:mfa.enrollRequiredTitle}} screen, click **{{ui:mfa.setUpMfa}}**.
    - If you are already signed in, open the workspace you want to protect, click your picture or initials at the top right of the page, and click **{{ui:nav.multiFactorAuth}}**.
2. The {{ui:mfa.statusTitle}} card shows **{{ui:mfa.notEnrolled}}**. Under its title is the workspace's policy, in capitals: DISABLED, OPTIONAL or REQUIRED.
3. Click **{{ui:mfa.setUpApp}}**. The {{ui:mfa.setUpAuthTitle}} panel opens.
4. In your authenticator app, add an account and scan the QR code on the page.
5. If you cannot scan it, choose to enter a key by hand in the app instead. Type the key shown under {{ui:mfa.setupKey}}, or click **{{ui:mfa.copy}}** and paste it. If the app asks for the type of key, choose time-based.
6. The app now shows a six-digit code that changes every 30 seconds. Type the current code into the box and click **{{ui:mfa.verifyEnable}}**.
7. If you came here while signing in, the page you were going to opens. Otherwise the page shows **{{ui:mfa.enrolledSuccess}}** and the status changes to **{{ui:mfa.enrolled}}**.

The QR code and the key are shown only during setup, and you cannot view them again later. To stop halfway, click **{{ui:mfa.cancelEnrollment}}**.

### With a passkey

1. Open the {{ui:mfa.pageTitle}} page, as in step 1 above.
2. Click **{{ui:mfa.addPasskey}}**. Your browser asks where to keep the passkey: this device, your phone, a password manager or a security key.
3. Confirm with your fingerprint, face, screen lock or the key's PIN.
4. If you came here while signing in, the page you were going to opens. Otherwise the page shows **{{ui:mfa.passkeyAdded}}** and lists it under {{ui:mfa.passkeysTitle}}.

You can add up to ten passkeys in a workspace, for example one on your computer and one on your phone. A second one, or an authenticator app beside it, means a lost device does not keep you out.

If you do not see **{{ui:mfa.addPasskey}}**, your browser does not support passkeys. Use an authenticator app instead.

## Make a workspace ask for its own code

Every sign-in already asks for one second step. This setting matters for people who belong to more than one workspace: it decides whether yours also asks them, the first time they open it, for the second step they set up there.

### Before you start

- Only an Owner or an Admin can change the policy.
- Set up MFA for your own account first. The app refuses {{ui:admin.security.policy.REQUIRED.label}} until at least one active Owner or Admin has MFA set up.

### Steps

1. Click **{{ui:nav.admin}}**, the gear icon at the bottom of the sidebar.
2. Under {{ui:admin.section.security}}, click **{{ui:admin.nav.security}}**.
3. In the {{ui:admin.security.mfaPolicyTitle}} card, pick one of three options:
    - **{{ui:admin.security.policy.DISABLED.label}}**: the workspace asks for nothing more than the second step given at sign-in.
    - **{{ui:admin.security.policy.OPTIONAL.label}}**: members who set up MFA in this workspace are also asked for it here.
    - **{{ui:admin.security.policy.REQUIRED.label}}**: every member is asked for the second step they set up in this workspace. Members who have not set up MFA here must do so first.
4. To ask everyone, pick **{{ui:admin.security.policy.REQUIRED.label}}**. A notice, {{ui:admin.security.beforeRequiredTitle}}, lists what to check first.
5. Click **{{ui:admin.security.saveSettings}}**, below the {{ui:admin.security.sessionSettingsTitle}} card. The page shows **{{ui:admin.security.settingsSaved}}**

## What happens next

- **After you set it up yourself.** Every sign-in now stops at {{ui:mfa.verifyTitle}}. Enter the current code from your app and click **{{ui:mfa.continueBtn}}**, or click **{{ui:mfa.usePasskey}}**.
- Finishing the set-up counts for the session you are in, so you are not asked again right away.
- You are not asked again until you sign out, or your session ends. A session lasts 30 days, unless your workspace set a shorter time.
- **After you change the policy.** The new policy applies at each person's next sign-in. People already signed in keep working until they sign in again.
- Members with MFA see {{ui:mfa.verifyTitle}} and enter a code or use their passkey.
- Members without MFA see {{ui:mfa.enrollRequiredTitle}}. They click **{{ui:mfa.setUpMfa}}** and follow the steps above. They cannot open any other page until they finish.
- While the policy is {{ui:admin.security.policy.REQUIRED.label}}, you cannot remove your last authenticator app or passkey. While you have two or more, you can remove any of them. Under the other policies you can remove the last one too, and you are asked to set one up again at your next sign-in.
- To make everyone sign in again, click **{{ui:admin.security.revokeAll}}** on the same page and click **{{ui:admin.security.revokeAllConfirmLabel}}** in the dialog. This signs out every active member of the workspace, and signs them out of every other workspace they belong to as well. A member who has not joined this workspace themselves and also works for another organization loses only the sessions opened for this workspace. You stay signed in on the browser you used. To be asked for a code yourself, sign out and sign in again.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| An error instead of {{ui:admin.security.settingsSaved}} after you pick {{ui:admin.security.policy.REQUIRED.label}} | No active Owner or Admin in the workspace has MFA set up | Set up MFA for your own account, then save again |
| **MFA is already enrolled and verified. Remove existing enrollment first.** when you click **{{ui:mfa.setUpApp}}** | You finished setting up the app in another tab or window | Reload the page. The status shows **{{ui:mfa.enrolled}}** |
| An invalid-code message when you click **{{ui:mfa.verifyEnable}}** | The code did not match the key | Enter the newest code from your app. If it still fails, check the key, and check that your phone sets its time automatically |
| Codes are rejected after you started setup a second time | Each click on **{{ui:mfa.setUpApp}}** makes a new key, so the old entry in your app no longer works | Delete the old entry from your app and add the new key |
| **{{ui:mfa.invalidCode}}** at sign-in | The code did not match, or it was already used. Each code works once, so the code you used to finish setup, or at your last sign-in, is refused | Wait for your app's next code and enter that. Codes change every 30 seconds, so check that your phone sets its time automatically |
| **Too many attempts. Try again in …** | You tried five times in this workspace within 15 minutes without getting in, or failed ten times within an hour across all your workspaces. A passkey that is not accepted counts as a try | Wait for the time the message gives, up to 30 minutes, then try again |
| **{{ui:mfa.enterCodeFirst}}** beside a message when you add or remove an app or a passkey | You already have one here, and have not used it since you signed in, for example because you signed in before you set it up | Click it, enter the current code from your app or use your passkey, then try again |
| **{{ui:mfa.passkeyCancelled}}** | The browser's window was closed, or it timed out | Try again and confirm on your device |
| **{{ui:mfa.passkeyAlreadyAdded}}** | You added a passkey on this device before | Use that one, or add one on another device |
| **{{ui:mfa.passkeyElsewhereTitle}}** at sign-in | A passkey works only on the web address where you made it | Follow the button to that address and sign in there. To sign in on this address too, set up an authenticator app, which works everywhere |
| The {{ui:mfa.pageTitle}} page shows **{{ui:mfa.notEnrolled}}**, but you set up MFA before | You set it up in another workspace. Each workspace has its own setup | Set it up in this workspace too |
| You are moving to a new phone | You cannot view the QR code or the key again, so you cannot copy them across | While you still have the old phone, sign in, click **{{ui:mfa.removeApp}}** and confirm. Then set it up again on the new phone, now or at your next sign-in. Under {{ui:admin.security.policy.REQUIRED.label}} the button is hidden while the app is your only second step: add a passkey first, then remove the app. Most passkeys are backed up to your Apple, Google, Microsoft or password manager account and come to the new phone by themselves |
| You lost your authenticator app and have no passkey, or lost both, and the sign-in page says **{{ui:mfa.cantAccess}}** | There are no backup codes, so you cannot pass the check on your own | Contact your workspace's Owner or Admin. They choose **{{ui:admin.members.resetMfa}}** in your row's menu on the {{ui:admin.nav.members}} page, and you set up an authenticator app or a passkey again at your next sign-in. Only an Owner can reset an Owner's or an AI admin's MFA |
