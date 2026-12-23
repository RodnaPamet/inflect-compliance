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
    });
}

/** Fetch the options, ask the browser, send back what it answered. */
async function exchange<Options>(
    base: string,
    ask: (options: Options) => Promise<unknown>,
): Promise<PasskeyOutcome> {
    const started = await post(`${base}/start`);
    if (!started.ok) return started.refusal;

    let response: unknown;
    try {
        response = await ask((started.body as { options: Options }).options);
    } catch (err) {
        const name = err instanceof Error ? err.name : '';
        return { ok: false, why: name === 'InvalidStateError' ? 'alreadyAdded' : 'cancelled' };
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
