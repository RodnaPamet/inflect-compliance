/**
 * Making and using a passkey from a page. The WebAuthn library is loaded when
 * the person presses the button, so no page carries it for everybody else.
 */

import type {
    PublicKeyCredentialCreationOptionsJSON,
    PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

export type PasskeyOutcome =
    | { ok: true }
    /** The person closed the browser's prompt, or it timed out. */
    | { ok: false; why: 'cancelled' }
    /** This browser does not use a passkey made on another address; it was made on `madeOn`. */
    | { ok: false; why: 'madeElsewhere'; madeOn: string }
    /** This device already holds a passkey for this workspace. */
    | { ok: false; why: 'alreadyAdded' }
    /** The server said no; `status` and `body` are its answer. */
    | { ok: false; why: 'refused'; status: number; body: unknown };

type ApiUrl = (path: string) => string;

export function browserHasPasskeys(): boolean {
    return typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function';
}

export async function addPasskey(apiUrl: ApiUrl): Promise<PasskeyOutcome> {
    return exchange(apiUrl('/security/mfa/enroll/passkey'), async (optionsJSON: PublicKeyCredentialCreationOptionsJSON) => {
        const { startRegistration } = await import('@simplewebauthn/browser');
        return startRegistration({ optionsJSON });
    });
}

export async function answerWithPasskey(apiUrl: ApiUrl): Promise<PasskeyOutcome> {
    return exchange(apiUrl('/security/mfa/challenge/passkey'), async (optionsJSON: PublicKeyCredentialRequestOptionsJSON) => {
        const { startAuthentication } = await import('@simplewebauthn/browser');
        return startAuthentication({ optionsJSON });
    }, (options) => options.rpId);
}

// ─── On the phone, by a QR code (`usecases/passkey-phone.ts`) ───────

/** Which of the two pages asks; the last part of the API path they share. */
export type PhonePasskeyUse = 'enroll' | 'challenge';

const phoneApi = (use: PhonePasskeyUse) => `/security/mfa/${use}/passkey/phone`;

/** Ask for a link. `url` is what the QR code holds; the secret travels in its fragment. */
export async function startPhonePasskey(
    apiUrl: ApiUrl,
    use: PhonePasskeyUse,
): Promise<{ ok: true; token: string; url: string } | { ok: false; refusal: PasskeyOutcome }> {
    const started = await post(apiUrl(`${phoneApi(use)}/start`));
    if (!started.ok) return started;
    const { token } = started.body as { token: string };
    return { ok: true, token, url: `${window.location.origin}/passkey#${token}` };
}

/** Hand in the number the phone shows. */
export async function finishPhonePasskey(
    apiUrl: ApiUrl,
    use: PhonePasskeyUse,
    answer: { token: string; number: string },
): Promise<PasskeyOutcome> {
    const finished = await post(apiUrl(`${phoneApi(use)}/verify`), answer);
    if (!finished.ok) return finished.refusal;
    const accepted = (finished.body as { success?: unknown } | null)?.success === true;
    return accepted ? { ok: true } : { ok: false, why: 'refused', status: finished.status, body: finished.body };
}

export type PhoneLink = { email: string; workspace: string } & (
    | { purpose: 'enroll'; options: PublicKeyCredentialCreationOptionsJSON }
    | { purpose: 'challenge'; options: PublicKeyCredentialRequestOptionsJSON }
);

/** On the phone: what the scanned secret stands for. Null when it is over; throws when it could not be asked. */
export async function openPhoneLink(token: string): Promise<PhoneLink | null> {
    const opened = await post('/api/auth/passkey-phone/open', { token });
    if (!opened.ok) {
        // A secret of the wrong shape is no link; anything else is worth another try.
        const status = opened.refusal.ok || opened.refusal.why !== 'refused' ? 0 : opened.refusal.status;
        if (status === 400) return null;
        throw new Error('The link could not be read');
    }
    return (opened.body as { link: PhoneLink | null }).link;
}

/** On the phone: make or use the passkey. The number to type on the computer, or why there is none. */
export async function answerPhoneLink(
    token: string,
    link: PhoneLink,
): Promise<{ number: string } | NotUsed | { why: 'refused' }> {
    let response: unknown;
    try {
        const { startRegistration, startAuthentication } = await import('@simplewebauthn/browser');
        response =
            link.purpose === 'enroll'
                ? await startRegistration({ optionsJSON: link.options })
                : await startAuthentication({ optionsJSON: link.options });
    } catch (err) {
        return whyNot(err, link.purpose === 'challenge' ? link.options.rpId : undefined);
    }
    const answered = await post('/api/auth/passkey-phone/answer', { token, response });
    const number = answered.ok ? (answered.body as { number: string | null }).number : null;
    return number ? { number } : { why: 'refused' };
}

type NotUsed = Extract<PasskeyOutcome, { why: 'cancelled' | 'alreadyAdded' | 'madeElsewhere' }>;

/** Why the browser gave no answer, for a passkey of the host `rpId`. */
function whyNot(err: unknown, rpId: string | undefined): NotUsed {
    const name = err instanceof Error ? err.name : '';
    // The browser refused the host itself, before showing anything.
    if (name === 'SecurityError' && rpId && rpId !== window.location.hostname) {
        return { ok: false, why: 'madeElsewhere', madeOn: rpId };
    }
    return { ok: false, why: name === 'InvalidStateError' ? 'alreadyAdded' : 'cancelled' };
}

/**
 * Fetch the options, ask the browser, send back what it answered. `madeOn`
 * reads the host a passkey being used was made on; one being made has none.
 */
async function exchange<Options>(
    base: string,
    ask: (options: Options) => Promise<unknown>,
    madeOn?: (options: Options) => string | undefined,
): Promise<PasskeyOutcome> {
    const started = await post(`${base}/start`);
    if (!started.ok) return started.refusal;

    const { options } = started.body as { options: Options };
    let response: unknown;
    try {
        response = await ask(options);
    } catch (err) {
        return whyNot(err, madeOn?.(options));
    }

    const finished = await post(`${base}/verify`, { response });
    if (!finished.ok) return finished.refusal;
    const accepted = (finished.body as { success?: unknown } | null)?.success === true;
    return accepted ? { ok: true } : { ok: false, why: 'refused', status: finished.status, body: finished.body };
}

type Posted =
    | { ok: true; status: number; body: unknown }
    | { ok: false; refusal: PasskeyOutcome };

async function post(url: string, body: unknown = {}): Promise<Posted> {
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const answer: unknown = await res.json().catch(() => null);
    return res.ok
        ? { ok: true, status: res.status, body: answer }
        : { ok: false, refusal: { ok: false, why: 'refused', status: res.status, body: answer } };
}
