# Accept your invitation

Your audit firm invites you to Infleqt Audit by email. Accepting the invitation gives you your own sign-in to your company's requests. The first time you sign in, you also set up a second step: a code from an app on your phone, or a passkey.

## Before you start

- Find the invitation email from your audit firm. It is written in the language of the person who invited you, and it contains a link. If you did not get the email, ask the firm to send you the link another way, for example by chat.
- The invitation works only for the email address it was sent to. Sign in with that address.
- An invitation lasts 7 days and works once. After that, ask the firm for a new one.
- Install an authenticator app on your phone, such as Google Authenticator, Authy or 1Password. You need it to finish signing in, unless you choose a passkey instead: your fingerprint, face or screen lock.

## Steps

1. Open the link in the invitation email. The page reads {{ui:invite.invitedTitle}}. It names your company, your role, **{{ui:roles.CLIENT}}**, and the date the invitation expires.
2. Click **{{ui:invite.signInToAccept}}**. The sign-in page opens. If you are already signed in with the invited address, the page shows **{{ui:invite.acceptInvitation}}** instead. Click it and go to step 5.
3. Sign in with the invited address, in one of these ways:
    - Click **{{ui:login.continueWithGoogle}}** or **{{ui:login.continueWithMicrosoft}}**, if the invited address is a Google or Microsoft account.
    - If you already have a password for Infleqt Audit, type your email address and password, then click **{{ui:login.submitLogin}}**.
    - If you have no password yet, click **{{ui:login.registerLink}}**. The {{ui:login.registerAccount}} form opens. Enter your name, the invited email address and a password of your choice, then click **{{ui:login.submitRegister}}**. This creates your account only.
4. If the sign-in page says {{ui:login.emailNotVerified}}, open the email Infleqt Audit sent you and click its link. Then open the invitation link again and sign in.
5. The {{ui:mfa.enrollRequiredTitle}} page opens. Click **{{ui:mfa.setUpMfa}}**. The {{ui:mfa.pageTitle}} page opens. Choose one of the two ways below.

### With an authenticator app

6. Click **{{ui:mfa.setUpApp}}**. The {{ui:mfa.setUpAuthTitle}} panel opens.
7. In your authenticator app, add an account and scan the QR code on the page. If you cannot scan it, type the key shown under {{ui:mfa.setupKey}} into the app instead, or click **{{ui:mfa.copy}}** and paste it.
8. The app shows a six-digit code that changes every 30 seconds. Type the current code into the box and click **{{ui:mfa.verifyEnable}}**. That code also finishes signing you in.

### With a passkey

6. Click **{{ui:mfa.addPasskey}}**. The button is there only if your browser supports passkeys.
7. Your device asks for your fingerprint, face or screen lock. Confirm it. That also finishes signing you in.

Your requests open, on the **{{ui:clientArea.requests}}** page.

## What happens next

- To sign in next time, open the Infleqt Audit sign-in page and sign in the same way you did the first time. Then type the current code from your authenticator app and click **{{ui:mfa.continueBtn}}**, or click **{{ui:mfa.usePasskey}}**. Infleqt Audit asks for this second step every time you sign in, whichever way you sign in.
- Keep the authenticator app on your phone. Infleqt Audit cannot show the QR code or the key again. A passkey works only at the web address where you added it.
- To sign out, click **{{ui:clientArea.signOut}}** at the top right of any page.
- Next, see [Answer a request](answer-a-request.md).

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:invite.notAvailableTitle}} when you open the link | The invitation expired, was withdrawn or was already used, or the firm sent you a newer one | Ask your audit firm for a new invitation |
| {{ui:invite.refused.INVITE_EMAIL_MISMATCH}} | You signed in with a different email address from the one invited | Ask your audit firm for a new invitation, sent to the address you sign in with |
| The invitation page says you are signed in with another address, and offers **{{ui:invite.switchAccount}}** | Your browser is signed in to a different account | Click **{{ui:invite.switchAccount}}**, then sign in with the invited address. Signing in again with the other account uses up the invitation |
| {{ui:invite.refused.INVITE_EXPIRED}} | More than 7 days passed since the invitation was sent | Ask your audit firm for a new invitation |
| **{{ui:login.invalidCredentials}}** | The email address or password is wrong | Check them and try again. To choose a new password, click **{{ui:login.forgotPassword}}** |
| **{{ui:mfa.invalidCode}}** | The code is wrong or has already been used | Wait for the app to show a new code and type it straight away. Check that your phone's clock is set automatically |
| You lost your phone, or you cannot use your authenticator app or passkey | Without one of them you cannot sign in | Ask a {{ui:roles.audit.OWNER}} or {{ui:roles.audit.ADMIN}} at your audit firm to reset your sign-in code. Then sign in again and set it up from step 5. The page's own hint says to ask an Owner or Admin of the workspace: at your audit firm, those are its partners and managers |
