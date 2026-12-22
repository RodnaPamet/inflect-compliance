/**
 * The external-write ladder's operator surface (#2861).
 *
 * The route shipped with the storage; this is the surface that makes it settable
 * by a person rather than by curl. That gap is not hypothetical — the identity
 * ladder's route existed for months with nothing calling it, and defect #3 of the
 * 2026-09-26 chain was the external-tool approval API shipping with no UI at all.
 *
 * Each assertion here covers a commitment that passes a source scan while being
 * visibly broken, which is why they are rendered tests and not guards:
 *
 *   1. The REFUSAL is on screen beside the control it disables. A disabled button
 *      with no reason is how an operator concludes the feature is broken.
 *   2. Widening is confirmed every time; narrowing is one click and never
 *      confirmed. Narrowing removes authority and is the emergency stop.
 *   3. A rung above what the runtime honours says so ONCE — and the control is
 *      disabled by the CEILING, not only by a refusal string happening to arrive.
 *   4. A refused PUT leaves the dialog open with the server's own sentence.
 */
import * as React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme', connectionId: 'conn_1' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/external-write-policy/conn_1',
    useSearchParams: () => new URLSearchParams(),
}));

// Interpolating `t`. A mock returning the raw string would leave every assertion
// reading "Widen to {mode}" — passing without ever proving the label names the
// rung it moves to.
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = (en as Record<string, unknown>)[ns] ?? {};
        const t = (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                dict,
            );
            if (typeof v !== 'string') return key;
            return values
                ? v.replace(/\{(\w+)\}/g, (m, name) => (name in values ? String(values[name]) : m))
                : v;
        };
        t.rich = t;
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

let permissions: Record<string, Record<string, boolean>> = { admin: { tenant_lifecycle: true } };
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    usePermissions: () => permissions,
    useMoneyFormatter: () => (n: number) => String(n),
}));

type Mode = 'DISABLED' | 'DRY_RUN' | 'PROPOSE_ONLY' | 'AUTOMATIC';

let payload: Record<string, unknown> | undefined;
let swrError: unknown = undefined;
const swrMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => ({ data: payload, error: swrError, isLoading: !payload && !swrError, mutate: swrMutate }),
}));

import { ExternalWriteLadderClient } from '@/app/t/[tenantSlug]/(app)/admin/external-write-policy/[connectionId]/ExternalWriteLadderClient';

/** The shape the GET returns, with the knobs each test needs. */
function makePayload(over: {
    mode?: Mode;
    refusals?: Partial<Record<Mode, string | null>>;
    maxMode?: Mode;
    modeSince?: string | null;
} = {}): Record<string, unknown> {
    const mode = over.mode ?? 'DISABLED';
    return {
        connectionId: 'conn_1',
        connectionName: 'Entra MCP',
        mode,
        modeSince: over.modeSince ?? '2026-09-01T00:00:00.000Z',
        evidenceInWindow: 0,
        maxMode: over.maxMode ?? 'DRY_RUN',
        refusals: {
            DISABLED: null,
            DRY_RUN: null,
            PROPOSE_ONLY: null,
            AUTOMATIC: null,
            ...over.refusals,
        },
        honoured: {
            maxMode: over.maxMode ?? 'DRY_RUN',
            // DERIVED from maxMode exactly as the route derives it, rather than
            // being its own knob. The knob it replaces was a hand-typed
            // `dispatchImplemented` that let a test build a payload the server
            // cannot produce — a capped ladder whose ceiling IS the top rung, or
            // an uncapped one below it. A fixture that can express an impossible
            // state is a fixture that can make a broken surface look correct.
            ceilingBelowTopRung: (over.maxMode ?? 'DRY_RUN') !== 'AUTOMATIC',
            minDays: 7,
            minEvidence: { DRY_RUN: 1, PROPOSE_ONLY: 1 },
        },
    };
}

beforeEach(() => {
    permissions = { admin: { tenant_lifecycle: true } };
    payload = makePayload();
    swrMutate.mockClear();
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch;
});

describe('the refusal is on screen, not just a disabled button', () => {
    it('renders the server\'s reason beside the widen control', () => {
        payload = makePayload({
            refusals: { DRY_RUN: 'DISABLED has been held for 0 of the 7 required days. 7 to go.' },
        });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByTestId('external-write-ladder-refusal')).toHaveTextContent(
            /0 of the 7 required days/,
        );
    });

    it('disables the widen control when a reason is present', () => {
        payload = makePayload({ refusals: { DRY_RUN: 'Not yet.' } });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByRole('button', { name: /Widen to Dry run/ })).toBeDisabled();
    });

    it('enables it when there is no reason — so the disabled state means something', () => {
        // The positive control. Without this, every "is disabled" assertion above
        // could be satisfied by a button that is always disabled.
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByRole('button', { name: /Widen to Dry run/ })).toBeEnabled();
    });
});

describe('the ceiling this build honours', () => {
    it('says so once, and does NOT also echo a per-rung refusal', () => {
        // Two sentences making the same point in different words is the
        // two-messages-one-card shape the identity page exists to avoid.
        payload = makePayload({
            mode: 'DRY_RUN',
            refusals: { PROPOSE_ONLY: 'PROPOSE_ONLY is above the ceiling this build honours (DRY_RUN).' },
        });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByText(/only as far as Dry run/)).toBeInTheDocument();
        expect(screen.queryByTestId('external-write-ladder-refusal')).not.toBeInTheDocument();
    });

    it('disables the widen control by the CEILING even when no refusal string arrives', () => {
        // The property that matters: the control must not depend on a derived
        // STRING. If the server changes how it words a refusal, a button gated
        // only on `blockedReason` sits enabled above a rung nothing honours.
        payload = makePayload({ mode: 'DRY_RUN', refusals: { PROPOSE_ONLY: null } });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByRole('button', { name: /Widen to Proposals only/ })).toBeDisabled();
    });
});

describe('widening is confirmed; narrowing is not', () => {
    it('widening opens a dialog and does not PUT until it is confirmed', async () => {
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        fireEvent.click(screen.getByRole('button', { name: /Widen to Dry run/ }));

        // Scoped to the dialog. The title renders in two nodes (Radix emits a
        // visually-hidden copy), and the page's own widen button shares the
        // confirm label — so an unscoped query matches more than one element and
        // the failure reads like a broken component rather than a broken query.
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getAllByText(/Widen to Dry run\?/).length).toBeGreaterThan(0);
        expect(global.fetch).not.toHaveBeenCalled();

        fireEvent.click(within(dialog).getByRole('button', { name: /^Widen to Dry run$/ }));
        await waitFor(() => expect(global.fetch).toHaveBeenCalled());
        const [, init] = (global.fetch as jest.Mock).mock.calls[0];
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body)).toEqual({ mode: 'DRY_RUN' });
    });

    it('narrowing PUTs immediately, with NO dialog — it is the emergency stop', async () => {
        payload = makePayload({ mode: 'DRY_RUN' });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);

        fireEvent.click(screen.getByRole('button', { name: /Narrow to Off/ }));
        await waitFor(() => expect(global.fetch).toHaveBeenCalled());
        // No confirmation was rendered at any point.
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).toEqual({
            mode: 'DISABLED',
        });
    });
});

describe('a refused PUT', () => {
    it('surfaces the SERVER\'s sentence rather than a generic failure', async () => {
        global.fetch = jest.fn(async () => ({
            ok: false,
            // THE REAL ENVELOPE (#3984). `withApiErrorHandling` answers a
            // non-2xx with `{ error: { code, message, requestId } }`, and this
            // fixture used to send `{ error: '<string>' }` -- the shape the
            // client's cast CLAIMED rather than the shape the server sends. So
            // a test named for showing the refusal passed while the real page
            // threw React #31 on that object and died in place of the alert.
            // A fixture is a claim about the server and belongs to the
            // server's shape, never the reader's assumption.
            json: async () => ({
                error: {
                    code: 'FORBIDDEN',
                    message: 'DRY_RUN has recorded 0 of the 1 required dry-run intents.',
                    requestId: 'req_test',
                },
            }),
        })) as unknown as typeof fetch;

        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        fireEvent.click(screen.getByRole('button', { name: /Widen to Dry run/ }));
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: /^Widen to Dry run$/ }));

        // The dialog must STAY OPEN over the refusal — `ConfirmDialog` closes on
        // resolve, so a swallowed rejection would close it over a message the
        // operator never read.
        await waitFor(() =>
            expect(screen.getAllByText(/recorded 0 of the 1 required/).length).toBeGreaterThan(0),
        );
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(swrMutate).not.toHaveBeenCalled();
    });
});

describe('the top of the ladder', () => {
    it('offers no widen control at AUTOMATIC', () => {
        payload = makePayload({ mode: 'AUTOMATIC', maxMode: 'AUTOMATIC' });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByText(/widest rung/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Widen to/ })).not.toBeInTheDocument();
    });
});

describe('external write ladder — refusals in words, the evidence condition, a kept page (#4878)', () => {
    afterEach(() => {
        swrError = undefined;
    });

    it('words a refusal from its code, with no stored mode name', () => {
        payload = {
            ...makePayload({ mode: 'DRY_RUN', maxMode: 'AUTOMATIC' }),
            refusals: { DISABLED: null, DRY_RUN: null, PROPOSE_ONLY: 'DRY_RUN has recorded 0 of the 1 …', AUTOMATIC: null },
            blocked: {
                DISABLED: null,
                DRY_RUN: null,
                PROPOSE_ONLY: { code: 'TOO_LITTLE_EVIDENCE', mode: 'DRY_RUN', count: 0, required: 1, kind: 'intents' },
                AUTOMATIC: null,
            },
        };
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        const reason = screen.getByTestId('external-write-ladder-refusal');
        expect(reason).toHaveTextContent('This step has recorded 0 dry-run intents and needs at least 1.');
        expect(reason.textContent).not.toContain('DRY_RUN');
    });

    it('states the evidence condition beside the days, with the count so far', () => {
        payload = { ...makePayload({ mode: 'DRY_RUN', maxMode: 'AUTOMATIC' }), evidenceInWindow: 3 };
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(document.getElementById('external-write-ladder-evidence')).toHaveTextContent(
            'Widening also needs at least 1 recorded dry-run intent in that time. Recorded so far: 3.',
        );
    });

    it('a failed load keeps the title, the breadcrumb and the links', () => {
        payload = undefined;
        swrError = new Error('500');
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
        expect(screen.getByText("Couldn't load the external write policy.")).toBeInTheDocument();
        expect(document.getElementById('external-write-ladder-links')).not.toBeNull();
    });

    it("links to the connection's passport and the proposal queue", () => {
        payload = makePayload({ mode: 'DRY_RUN' });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        const links = document.getElementById('external-write-ladder-links') as HTMLElement;
        const hrefs = Array.from(links.querySelectorAll('a')).map((a) => a.getAttribute('href'));
        expect(hrefs).toEqual(['/t/acme/admin/integrations/conn_1', '/t/acme/agents/proposals']);
    });
});

describe("the token for Inflect's own endpoint", () => {
    const answer = (status: number, body: unknown) => {
        (global.fetch as jest.Mock).mockResolvedValue({
            ok: status < 400,
            status,
            json: async () => body,
        });
    };

    it('is not mentioned for a connection to any other server', () => {
        payload = { ...makePayload(), outboundToken: null };
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(document.getElementById('external-write-outbound-token')).toBeNull();
    });

    it('says a connection without one is refused, and issues it without showing it', async () => {
        payload = { ...makePayload(), outboundToken: 'NOT_ISSUED' };
        answer(200, { token: 'Bearer conn_1.the-secret-half', rotated: false });
        const { container } = render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.getByText(/every call it makes is refused/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Issue token' }));
        await waitFor(() => expect(swrMutate).toHaveBeenCalled());
        expect(global.fetch).toHaveBeenCalledWith('/api/t/acme/admin/mcp-server-token/conn_1', {
            method: 'POST',
        });
        expect(container.textContent).not.toContain('the-secret-half');
    });

    it('offers a replacement once one is issued', () => {
        payload = { ...makePayload(), outboundToken: 'ISSUED' };
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        expect(screen.queryByText(/every call it makes is refused/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Issue a new token' })).toBeEnabled();
    });

    it.each([
        ['oauth_configured', /set up for OAuth/],
        ['not_own_endpoint', /not an endpoint of this Inflect deployment/],
    ])('words the refusal %s itself', async (reason, sentence) => {
        payload = { ...makePayload(), outboundToken: 'NOT_ISSUED' };
        answer(409, { error: 'the server sentence', reason });
        render(<ExternalWriteLadderClient connectionId="conn_1" />);
        fireEvent.click(screen.getByRole('button', { name: 'Issue token' }));
        expect(await screen.findByText(sentence)).toBeInTheDocument();
        expect(screen.queryByText('the server sentence')).toBeNull();
        expect(swrMutate).not.toHaveBeenCalled();
    });
});
