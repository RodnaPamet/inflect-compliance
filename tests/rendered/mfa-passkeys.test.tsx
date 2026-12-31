/**
 * Passkeys on the two MFA pages: adding and removing one's own, and answering
 * the sign-in challenge with one. The browser's own prompt is
 * `@simplewebauthn/browser`, mocked here; what the server makes of the answers
 * is tests/integration/passkey-second-factor.test.ts.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const startRegistration = jest.fn();
const startAuthentication = jest.fn();
jest.mock('@simplewebauthn/browser', () => ({
    startRegistration: (...args: unknown[]) => startRegistration(...args),
    startAuthentication: (...args: unknown[]) => startAuthentication(...args),
}));

let search = '';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/security/mfa',
    useSearchParams: () => new URLSearchParams(search),
}));

// One translator per namespace, as next-intl keeps it, so an effect that depends
// on `t` runs once; `createTranslator` also reads the plural in the lockout text.
jest.mock('next-intl', () => {
    const mock = jest.requireActual('../../__mocks__/next-intl.js');
    const messages = jest.requireActual('../../messages/en.json');
    const made = new Map<string, unknown>();
    return {
        ...mock,
        useTranslations: (namespace: string) => {
            if (!made.has(namespace)) {
                const t = mock.createTranslator({ locale: 'en', messages, namespace });
                made.set(namespace, Object.assign(t, { rich: mock.useTranslations(namespace).rich }));
            }
            return made.get(namespace);
        },
    };
});

import UserMfaPage from '@/app/t/[tenantSlug]/(app)/security/mfa/page';
import MfaChallengePage from '@/app/t/[tenantSlug]/(app)/auth/mfa/page';
import PhonePasskeyPage from '@/app/passkey/page';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { getPermissionsForRole } from '@/lib/permissions';

const { mfa } = jest.requireActual('../../messages/en.json');

const passkey = (over: Record<string, unknown> = {}) => ({
    id: 'pk-1',
    createdAt: '2026-12-01T09:00:00.000Z',
    lastUsedAt: null,
    synced: true,
    madeOn: 'app.example.com',
    usableHere: true,
    ...over,
});
type Reply = { status?: number; body: unknown };

/** Answers by `METHOD path-suffix`; the status read takes `status` each time. */
function server(status: () => Record<string, unknown>, replies: Record<string, Reply> = {}) {
    const calls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const call = `${init?.method ?? 'GET'} ${String(input).replace('/api/t/acme/security/mfa/', '')}`;
        calls.push(call);
        const reply: Reply =
            replies[call] ??
            (call === 'GET enroll'
                ? {
                      body: {
                          isEnrolled: false,
                          isVerified: false,
                          enrolledAt: null,
                          verifiedAt: null,
                          tenantMfaPolicy: 'OPTIONAL',
                          mfaRequired: false,
                          lastFactorStays: false,
                          passkeys: [],
                          passkeysAvailable: true,
                          ...status(),
                      },
                  }
                : { body: {} });
        const code = reply.status ?? 200;
        return { ok: code < 400, status: code, json: async () => reply.body } as unknown as Response;
    }) as unknown as typeof fetch;
    return calls;
}

function show(page: React.ReactElement) {
    render(
        <TooltipProvider>
            <TenantProvider
                value={{
                    userId: 'alice',
                    tenantId: 'tenant-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'EDITOR',
                    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
                    appPermissions: getPermissionsForRole('EDITOR'),
                    modules: { processCanvas: false },
                }}
            >
                {page}
            </TenantProvider>
        </TooltipProvider>,
    );
}

const press = async (button: HTMLElement) => act(async () => void fireEvent.click(button));
const button = (name: string) => screen.findByRole('button', { name });

beforeEach(() => {
    search = '';
    window.history.replaceState({}, '', '/t/acme/auth/mfa');
    startRegistration.mockReset().mockResolvedValue({ id: 'made' });
    startAuthentication.mockReset().mockResolvedValue({ id: 'signed' });
    (window as unknown as { PublicKeyCredential: unknown }).PublicKeyCredential = function PublicKeyCredential() {};
});
afterAll(() => {
    delete (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential;
});

describe('the MFA page', () => {
    it('adds a passkey and lists it', async () => {
        let mine: unknown[] = [];
        const calls = server(() => ({ passkeys: mine }), {
            'POST enroll/passkey/start': { body: { options: { challenge: 'c' } } },
            'POST enroll/passkey/verify': { body: { success: true } },
        });
        startRegistration.mockImplementation(async () => {
            mine = [passkey()];
            return { id: 'made' };
        });

        show(<UserMfaPage />);
        await press(await button(mfa.addPasskey));

        expect(startRegistration).toHaveBeenCalledWith({ optionsJSON: { challenge: 'c' } });
        expect(calls).toContain('POST enroll/passkey/verify');
        expect(await screen.findByText(mfa.passkeyAdded)).toBeInTheDocument();
        expect(within(await screen.findByTestId('mfa-passkeys')).getByText(mfa.passkeyNeverUsed, { exact: false })).toBeInTheDocument();
        expect(screen.getByText(mfa.enrolled)).toBeInTheDocument();
    });

    it.each([
        ['closed the prompt', 'NotAllowedError', mfa.passkeyCancelled],
        ['already has one on this device', 'InvalidStateError', mfa.passkeyAlreadyAdded],
    ])('says so when the person %s', async (_what, name, message) => {
        const calls = server(() => ({}), { 'POST enroll/passkey/start': { body: { options: {} } } });
        startRegistration.mockRejectedValue(Object.assign(new Error('no'), { name }));
        show(<UserMfaPage />);
        await press(await button(mfa.addPasskey));
        expect(await screen.findByText(message)).toBeInTheDocument();
        expect(calls).not.toContain('POST enroll/passkey/verify');
    });

    it('does not offer one where the address or the browser has none', async () => {
        server(() => ({ passkeysAvailable: false }));
        show(<UserMfaPage />);
        await button(mfa.setUpApp);
        expect(screen.queryByRole('button', { name: mfa.addPasskey })).toBeNull();
    });

    it('removes one after a confirmation', async () => {
        let mine = [passkey(), passkey({ id: 'pk-2', madeOn: 'audit.example.com', usableHere: false })];
        const calls = server(() => ({ passkeys: mine }));
        show(<UserMfaPage />);
        const list = await screen.findByTestId('mfa-passkeys');
        expect(within(list).getByText('Works only on audit.example.com')).toBeInTheDocument();

        await press(within(list).getAllByRole('button', { name: mfa.removePasskey })[0]);
        expect(calls).not.toContain('DELETE enroll/passkeys/pk-1');
        mine = mine.slice(1);
        await press(within(await screen.findByRole('dialog')).getByRole('button', { name: mfa.removePasskey }));
        expect(calls).toContain('DELETE enroll/passkeys/pk-1');
        expect(await screen.findByText(mfa.passkeyRemoved)).toBeInTheDocument();
    });

    // The server's answer, not the workspace's own policy: a Client is held to
    // REQUIRED where the workspace says DISABLED.
    it.each(['REQUIRED', 'DISABLED'])('offers no removal of the last factor where it stays (policy %s)', async (policy) => {
        server(() => ({ tenantMfaPolicy: policy, lastFactorStays: true, passkeys: [passkey()] }));
        show(<UserMfaPage />);
        const list = await screen.findByTestId('mfa-passkeys');
        expect(within(list).queryByRole('button', { name: mfa.removePasskey })).toBeNull();
    });

    it('offers it while another factor is there', async () => {
        server(() => ({ lastFactorStays: true, isVerified: true, passkeys: [passkey()] }));
        show(<UserMfaPage />);
        const list = await screen.findByTestId('mfa-passkeys');
        expect(within(list).getByRole('button', { name: mfa.removePasskey })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: mfa.removeApp })).toBeInTheDocument();
    });
});

describe('the sign-in challenge', () => {
    const challenge = { 'POST challenge/passkey/start': { body: { options: { challenge: 'c' } } } };

    it('takes a passkey, refreshes the session and goes on', async () => {
        search = 'next=%2Ft%2Facme%2Fauth%2Fmfa%23after-mfa';
        const calls = server(() => ({ passkeys: [passkey()] }), {
            ...challenge,
            'POST challenge/passkey/verify': { body: { success: true } },
        });
        show(<MfaChallengePage />);
        // No authenticator app, so no box for a code there is none of.
        const use = await button(mfa.usePasskey);
        expect(screen.queryByLabelText(mfa.codeLabel)).toBeNull();
        await press(use);

        await waitFor(() => expect(window.location.hash).toBe('#after-mfa'));
        expect(calls.indexOf('GET /api/auth/session')).toBeGreaterThan(calls.indexOf('POST challenge/passkey/verify'));
        expect(calls).toContain('POST challenge/passkey/verify');
    });

    it('offers one passkey button, and the QR code only once the passkey here has not worked', async () => {
        server(() => ({ isVerified: true, passkeys: [passkey()] }), challenge);
        startAuthentication.mockRejectedValue(Object.assign(new Error('closed'), { name: 'NotAllowedError' }));
        show(<MfaChallengePage />);
        const use = await button(mfa.usePasskey);
        expect(screen.queryByRole('button', { name: mfa.phonePasskey.use })).toBeNull();
        expect(screen.queryByText('or enter a code')).toBeNull();

        await press(use);
        expect(await screen.findByTestId('mfa-challenge-error')).toHaveTextContent(mfa.passkeyCancelled);
        expect(await button(mfa.phonePasskey.use)).toBeEnabled();
        // Nothing is asked for until the person wants the code.
        expect(screen.queryByAltText(mfa.phonePasskey.qrAlt)).toBeNull();
    });

    it('offers the QR code at once where this browser has no passkeys', async () => {
        delete (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential;
        server(() => ({ passkeys: [passkey()] }));
        show(<MfaChallengePage />);
        expect(await button(mfa.phonePasskey.use)).toBeEnabled();
    });

    it('offers both when both are set up', async () => {
        server(() => ({ isVerified: true, passkeys: [passkey()] }));
        show(<MfaChallengePage />);
        expect(await button(mfa.usePasskey)).toBeInTheDocument();
        expect(screen.getByLabelText(mfa.codeLabel)).toBeInTheDocument();
    });

    it.each([
        ['refused', { body: { success: false } }, mfa.passkeyFailed],
        ['locked out', { status: 429, body: { success: false, retryAfterMs: 30_000 } }, 'Too many attempts. Try again in 30 seconds.'],
    ])('stays when the passkey is %s', async (_what, verify, message) => {
        const calls = server(() => ({ passkeys: [passkey()] }), { ...challenge, 'POST challenge/passkey/verify': verify });
        show(<MfaChallengePage />);
        await press(await button(mfa.usePasskey));
        expect(await screen.findByTestId('mfa-challenge-error')).toHaveTextContent(message);
        expect(calls).not.toContain('GET /api/auth/session');
    });

    describe('when the browser refuses a passkey made on another address', () => {
        const elsewhere = { 'POST challenge/passkey/start': { body: { options: { challenge: 'c', rpId: 'old.example.com' } } } };
        beforeEach(() => {
            startAuthentication.mockRejectedValue(Object.assign(new Error('refused'), { name: 'SecurityError' }));
        });

        it('points there somebody who has nothing else', async () => {
            server(() => ({ passkeys: [passkey({ madeOn: 'old.example.com' })] }), elsewhere);
            show(<MfaChallengePage />);
            await press(await button(mfa.usePasskey));
            expect(await screen.findByRole('link', { name: 'Go to old.example.com' })).toHaveAttribute('href', 'https://old.example.com/login');
            // Their phone's browser may still take it.
            expect(await button(mfa.phonePasskey.use)).toBeEnabled();
        });

        it('leaves the code to somebody who has the app, and says why', async () => {
            server(() => ({ isEnrolled: true, isVerified: true, passkeys: [passkey({ madeOn: 'old.example.com' })] }), elsewhere);
            show(<MfaChallengePage />);
            await press(await button(mfa.usePasskey));
            expect(await screen.findByTestId('mfa-challenge-error')).toHaveTextContent('You added your passkey on old.example.com');
            expect(screen.getByLabelText(mfa.codeLabel)).toBeInTheDocument();
        });
    });

    it('points to the address the passkey was made on', async () => {
        server(() => ({ passkeys: [passkey({ madeOn: 'audit.example.com', usableHere: false })] }));
        show(<MfaChallengePage />);
        expect(await screen.findByRole('link', { name: 'Go to audit.example.com' })).toHaveAttribute(
            'href',
            'https://audit.example.com/login',
        );
        expect(document.getElementById('mfa-go-enroll-btn')).toBeNull();
    });
});

describe('a passkey on the phone, by our own QR code', () => {
    const text = mfa.phonePasskey;
    const started = { body: { token: 'T'.repeat(43) } };
    /** On the sign-in challenge, the QR code is offered once the passkey here has not worked. */
    const passkeyHereFails = async () => {
        startAuthentication.mockRejectedValue(Object.assign(new Error('closed'), { name: 'NotAllowedError' }));
        await press(await button(mfa.usePasskey));
    };
    const type = async (number: string) => {
        await act(async () => void fireEvent.change(await screen.findByLabelText(text.numberLabel), { target: { value: number } }));
        await press(await button(text.confirm));
    };

    it('is added when the number is right, and says why when it is not', async () => {
        const verify: Reply = { body: { success: false, reason: 'WRONG_NUMBER' } };
        let mine: unknown[] = [];
        const calls = server(() => ({ passkeys: mine }), {
            'POST enroll/passkey/phone/start': started,
            'POST enroll/passkey/phone/verify': verify,
        });
        show(<UserMfaPage />);
        await press(await button(text.use));
        expect(await screen.findByAltText(text.qrAlt)).toBeInTheDocument();

        await type('111111');
        expect(await screen.findByTestId('mfa-phone-passkey-error')).toHaveTextContent(text.refused.WRONG_NUMBER);

        verify.body = { success: true };
        mine = [passkey()];
        await type('123456');
        expect(await screen.findByText(mfa.passkeyAdded)).toBeInTheDocument();
        expect(await screen.findByTestId('mfa-passkeys')).toBeInTheDocument();
        expect(screen.queryByAltText(text.qrAlt)).toBeNull();
        expect(calls.filter((call) => call === 'POST enroll/passkey/phone/verify')).toHaveLength(2);
    });

    it('is offered where the browser itself has no passkeys', async () => {
        delete (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential;
        server(() => ({}));
        show(<UserMfaPage />);
        expect(await button(text.use)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: mfa.addPasskey })).toBeNull();
    });

    it('finishes a sign-in', async () => {
        search = 'next=%2Ft%2Facme%2Fauth%2Fmfa%23by-phone';
        const calls = server(() => ({ passkeys: [passkey()] }), {
            'POST challenge/passkey/phone/start': started,
            'POST challenge/passkey/phone/verify': { body: { success: true } },
            'POST challenge/passkey/start': { body: { options: { challenge: 'c' } } },
        });
        show(<MfaChallengePage />);
        await passkeyHereFails();
        await press(await button(text.use));
        await type('123456');
        await waitFor(() => expect(window.location.hash).toBe('#by-phone'));
        expect(calls).toContain('GET /api/auth/session');
    });

    it('offers a new code when the old one is over', async () => {
        server(() => ({ passkeys: [passkey()] }), {
            'POST challenge/passkey/phone/start': started,
            'POST challenge/passkey/phone/verify': { body: { success: false, reason: 'START_AGAIN' } },
            'POST challenge/passkey/start': { body: { options: { challenge: 'c' } } },
        });
        show(<MfaChallengePage />);
        await passkeyHereFails();
        await press(await button(text.use));
        await type('123456');
        expect(await screen.findByTestId('mfa-phone-passkey-error')).toHaveTextContent(text.refused.START_AGAIN);
        await press(await button(text.newCode));
        expect(await screen.findByAltText(text.qrAlt)).toBeInTheDocument();
    });

    describe('on the phone', () => {
        const link = { purpose: 'challenge', email: 'pat@example.com', workspace: 'Acme', options: { challenge: 'c' } };
        const open = 'POST /api/auth/passkey-phone/open';
        const answer = 'POST /api/auth/passkey-phone/answer';
        const load = () => render(<PhonePasskeyPage />);

        it('names the account, uses the passkey and shows the number', async () => {
            server(() => ({}), { [open]: { body: { link } }, [answer]: { body: { number: '012345' } } });
            load();
            expect(await screen.findByText(/pat@example\.com to Acme/)).toBeInTheDocument();
            await press(await button(text.challengeGo));
            expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: 'c' } });
            expect(await screen.findByTestId('phone-passkey-number')).toHaveTextContent('012345');
        });

        it('adds one for a code that adds', async () => {
            server(() => ({}), {
                [open]: { body: { link: { ...link, purpose: 'enroll' } } },
                [answer]: { body: { number: '012345' } },
            });
            load();
            await press(await button(text.enrollGo));
            expect(startRegistration).toHaveBeenCalled();
            expect(await screen.findByTestId('phone-passkey-number')).toBeInTheDocument();
        });

        it('lets a refused passkey be tried again', async () => {
            server(() => ({}), { [open]: { body: { link } }, [answer]: { body: { number: null } } });
            load();
            await press(await button(text.challengeGo));
            expect(await screen.findByText(text.failed.refused)).toBeInTheDocument();
            expect(await button(text.challengeGo)).toBeEnabled();
        });

        it('names the address of a passkey this phone refuses here', async () => {
            const options = { challenge: 'c', rpId: 'old.example.com' };
            startAuthentication.mockRejectedValue(Object.assign(new Error('refused'), { name: 'SecurityError' }));
            server(() => ({}), { [open]: { body: { link: { ...link, options } } } });
            load();
            await press(await button(text.challengeGo));
            expect(await screen.findByText(/sign in at old\.example\.com/)).toBeInTheDocument();
        });

        it.each([
            ['over', { body: { link: null } }, text.overTitle],
            ['no code at all', { status: 400, body: null }, text.overTitle],
            ['not to be had just now', { status: 500, body: null }, text.openFailed],
        ])('says so when the code is %s', async (_what, reply, message) => {
            server(() => ({}), { [open]: reply });
            load();
            expect(await screen.findByText(message)).toBeInTheDocument();
        });
    });
});
