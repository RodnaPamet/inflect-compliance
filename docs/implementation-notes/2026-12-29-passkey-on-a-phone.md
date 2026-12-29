# 2026-12-29 — A passkey on the phone, by our own QR code

**Commit:** `feat(auth): a passkey on the phone, by a QR code in every browser`

## Design

The owner's browser on Linux asked to "touch your security key" and offered no way
to the phone. The QR code people know is the browser's, needs Bluetooth, and is
missing in Firefox on Linux. The owner chose a code of our own (2026-12-29).

```
computer  start   -> 256-bit secret, QR code of /passkey#<secret>
phone     open    -> email, workspace, WebAuthn options
          answer  -> passkey checked -> six-digit number, shown on the phone
computer  verify  -> number typed -> passkey added / pass recorded
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/passkey-phone.ts` | The four steps |
| `PasskeyPhoneLink`, `20270326100000_passkey_phone_link` | The open code, five minutes |
| `src/app/passkey/page.tsx`, `api/auth/passkey-phone/` | The phone's side, public |
| `src/components/auth/PhonePasskey.tsx` | The code and the number's box, on both MFA pages |

## Decisions

- **The number goes from the phone to the computer.** Shown the other way, it would
  sit beside the QR code and travel with it to a victim. This way a stolen password
  plus a scanned code is not enough: the victim must also hand over the number, as
  with an authenticator code. That is weaker than a passkey used directly, and the
  owner accepted it.
- **Adding waits for the number too**, or whoever photographs the screen could add
  their own phone.
- **Nothing is polled.** The person comes back to the computer to type anyway.
- **The secret is in the fragment**, so no access log or `Referer` carries it.
