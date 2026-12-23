/**
 * The write ladder's operator surface.
 *
 * The PUT route has existed since the ladder shipped and nothing in the product
 * called it, so a tenant could only be moved off DISABLED by a hand-made request
 * from an OWNER session. These tests cover the surface that was missing, and they
 * assert the three commitments that make it more than a settings form — each of
 * which passes a source scan while being visibly broken, which is why they are
 * here and not in tests/guards.
 *
 *   1. The REFUSAL is on screen next to the control it disables. A disabled
 *      button with no reason is how an operator concludes the feature is broken.
 *   2. Widening is confirmed every time; narrowing is one click and never
 *      confirmed. Narrowing is the emergency stop — a dialog in front of it is a
 *      reason to hesitate at the moment nobody should.
 *   3. A rung above what the runtime honours says so. The leaver pass clamps
 *      itself and the joiner has no implementation. Neither is settable-and-
 *      inert any more: #2187 raised the leaver clamp to AUTOMATIC, and the
 *      joiner is refused at both ends since 2026-09-01. Silence there would
 *      still be worse than a refusal, which is why both now refuse.
 *
 * Plus the failure path, which the primitive's contract makes easy to get wrong:
 * `Modal.Confirm` closes on resolve, so a swallowed refusal would close the
 * dialog over a message the operator never read.
 */
import * as React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/identity-write-policy',
    useSearchParams: () => new URLSearchParams(),
}));

// Interpolating `t`. The sibling identity test's mock returns the raw string,
// which would leave every assertion reading "Widen to {mode}" — i.e. passing
// without ever proving the label names the rung it moves to.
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

let permissions = { admin: { tenant_lifecycle: true } };
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    usePermissions: () => permissions,
}));

type Mode = 'DISABLED' | 'DRY_RUN' | 'AUTOMATIC';

let payload: Record<string, unknown> | undefined;
const swrMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => ({ data: payload, error: undefined, isLoading: !payload, mutate: swrMutate }),
}));

import { WriteLadderClient } from '@/app/t/[tenantSlug]/(app)/admin/identity-write-policy/WriteLadderClient';
import IdentityWritePolicyPage from '@/app/t/[tenantSlug]/(app)/admin/identity-write-policy/page';

function state(mode: Mode, over: Record<string, unknown> = {}) {
    const ladder: Mode[] = ['DISABLED', 'DRY_RUN', 'AUTOMATIC'];
    const i = ladder.indexOf(mode);
    return { mode, dryRunSince: null, nextMode: ladder[i + 1] ?? null, blockedReason: null, ...over };
}

function setPayload(leaver: Record<string, unknown>, over: Record<string, unknown> = {}) {
    payload = {
        directions: { leaver, joiner: state('DISABLED') },
        dryRunMinDays: 7,
        honoured: {
            leaver: { maxMode: 'DRY_RUN', implemented: true },
            joiner: { maxMode: 'DISABLED', implemented: false },
        },
        ...over,
    };
}

/** Returns the PUT bodies the component actually sent. */
function mockFetch(response: { ok: boolean; error?: string } = { ok: true }) {
    const bodies: Array<Record<string, unknown>> = [];
    const fn = jest.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return {
            ok: response.ok,
            // THE REAL ENVELOPE (#3984). This sent `{ error: '<string>' }` --
            // the shape the client's cast CLAIMED, not the shape
            // `withApiErrorHandling` sends, which is
            // `{ error: { code, message, requestId } }`. So the refusal test
            // below passed while the real page handed that object to JSX and
            // threw React #31, dying in place of the alert the test asserted.
            // The helper's own signature keeps taking a plain string, because
            // what a caller cares about is the sentence; what the WIRE carries
            // is this module's business and must match production.
            json: async () =>
                response.ok
                    ? {}
                    : {
                          error: {
                              code: 'FORBIDDEN',
                              message: response.error,
                              requestId: 'req_test',
                          },
                      },
        } as Response;
    });
    global.fetch = fn as unknown as typeof fetch;
    return bodies;
}

/**
 * One direction's labelled region. Both directions render structurally
 * identical controls with the SAME words on them — "Widen to Dry run" is in
 * both when both sit at Off — so an unscoped locator matches two nodes and the
 * test either explodes or, worse, silently drives the wrong direction.
 */
function card(name: RegExp) {
    return screen.getByRole('region', { name });
}

beforeEach(() => {
    jest.clearAllMocks();
    permissions = { admin: { tenant_lifecycle: true } };
    setPayload(state('DISABLED'));
});

describe('identity write ladder — the operator surface', () => {
    it('shows the refusal beside the control it disables', () => {
        setPayload(
            state('DRY_RUN', {
                dryRunSince: '2026-08-19T00:00:00.000Z',
                blockedReason: 'Must remain in DRY_RUN for 7 days before widening.',
            }),
        );
        render(<WriteLadderClient />);

        const widen = screen.getByRole('button', { name: /Widen to Automatic/i });
        expect(widen).toBeDisabled();
        // The reason is the whole point: a greyed button that explains nothing
        // sends the operator hunting for a bug that is not there.
        expect(
            screen.getByText('Must remain in DRY_RUN for 7 days before widening.'),
        ).toBeInTheDocument();
    });

    it('names the HR system both directions believe', () => {
        setPayload(state('DISABLED'), { hrisFeeds: [{ name: 'Corp HR', provider: 'bamboohr' }] });
        render(<WriteLadderClient />);
        expect(screen.getByTestId('write-ladder-hris-feed')).toHaveTextContent(
            'Leavers and joiners are read from this HR system: Corp HR (BambooHR).',
        );
    });

    it('says when no HR system is switched on', () => {
        setPayload(state('DISABLED'), { hrisFeeds: [] });
        render(<WriteLadderClient />);
        expect(screen.getByTestId('write-ladder-hris-feed')).toHaveTextContent('No HR system is switched on');
    });

    it('names each directory switched on, and what it permits', () => {
        setPayload(state('DISABLED'), {
            directories: [
                { name: 'Corp', provider: 'entra-id', leaverWrites: true, joinerWrites: true },
                { name: 'Plant AD', provider: 'active-directory', leaverWrites: false, joinerWrites: false },
            ],
        });
        render(<WriteLadderClient />);
        const notice = screen.getByTestId('write-ladder-directory');
        expect(notice).toHaveTextContent('Leavers and joiners are acted on in this directory:');
        expect(notice).toHaveTextContent('Corp (Microsoft Entra ID), disabling and creating accounts allowed;');
        expect(notice).toHaveTextContent(/Plant AD \(.*Active Directory.*\), writes not allowed\./);
    });

    it.each([
        [true, false, 'disabling accounts allowed'],
        [false, true, 'creating accounts allowed'],
    ])('says which of the two is allowed (leaver %s, joiner %s)', (leaverWrites, joinerWrites, words) => {
        setPayload(state('DISABLED'), {
            directories: [{ name: 'Corp', provider: 'entra-id', leaverWrites, joinerWrites }],
        });
        render(<WriteLadderClient />);
        expect(screen.getByTestId('write-ladder-directory')).toHaveTextContent(`Corp (Microsoft Entra ID), ${words}.`);
    });

    it('says when no directory Inflect can write to is switched on', () => {
        setPayload(state('DISABLED'), { directories: [] });
        render(<WriteLadderClient />);
        expect(screen.getByTestId('write-ladder-directory')).toHaveTextContent(
            'No directory Inflect can write to is switched on',
        );
    });

    it('confirms a widen and writes nothing until the operator confirms', async () => {
        const bodies = mockFetch();
        render(<WriteLadderClient />);

        fireEvent.click(within(card(/Leavers/i)).getByRole('button', { name: /Widen to Dry run/i }));
        expect(bodies).toHaveLength(0);

        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: /Widen to Dry run/i }));

        await waitFor(() => expect(bodies).toEqual([{ direction: 'leaver', mode: 'DRY_RUN' }]));
        expect(swrMutate).toHaveBeenCalled();
    });

    it('narrows on one click, with no dialog in front of the emergency stop', async () => {
        setPayload(state('AUTOMATIC'));
        const bodies = mockFetch();
        render(<WriteLadderClient />);

        fireEvent.click(within(card(/Leavers/i)).getByRole('button', { name: /Narrow to Dry run/i }));

        await waitFor(() => expect(bodies).toEqual([{ direction: 'leaver', mode: 'DRY_RUN' }]));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('keeps the dialog open on a refused widen and shows the refusal in it', async () => {
        mockFetch({ ok: false, error: 'Cannot widen more than one rung at a time.' });
        render(<WriteLadderClient />);

        fireEvent.click(within(card(/Leavers/i)).getByRole('button', { name: /Widen to Dry run/i }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: /Widen to Dry run/i }));

        // Closing over the refusal would leave the operator with no idea why
        // nothing changed — `Modal.Confirm` only stays open if onConfirm rejects.
        await waitFor(() =>
            expect(
                within(screen.getByRole('dialog')).getByText(
                    'Cannot widen more than one rung at a time.',
                ),
            ).toBeInTheDocument(),
        );
    });

    it('warns when the rung is above what the runtime will act on', () => {
        // The fixture's `honoured.leaver.maxMode` is DRY_RUN, so AUTOMATIC is
        // above it. That is not today's production clamp — #2187 raised the real
        // one to AUTOMATIC — and the case is kept deliberately: the banner is
        // about the RELATION between two values the server sends, not about a
        // particular rung, and the pass is free to clamp itself again. Written
        // when the retired PROPOSE rung made that state easy to reach; it now
        // needs the top rung, which is the only rung that can be above a lowered
        // ceiling on a three-rung ladder.
        setPayload(state('AUTOMATIC'));
        render(<WriteLadderClient />);
        expect(within(card(/Leavers/i)).getByText(/above what the product will act on/i))
            .toBeInTheDocument();
    });

    it('says a switched-off direction is switched off, rather than pretending it works', () => {
        // The brake (`DIRECTION_IMPLEMENTED`) is true for both directions today;
        // the fixture sets the joiner's false to prove the page still says so.
        // The old sentence claimed the joiner was not built, which #2949 made
        // false (#4874).
        render(<WriteLadderClient />);
        expect(within(card(/Joiners/i)).getByText(/switched off in this build/i)).toBeInTheDocument();
    });

    it('disables the joiner widen control, and says why, while the joiner is switched off', () => {
        render(<WriteLadderClient />);
        const joiner = card(/Joiners/i);

        // The fixture gives the joiner `blockedReason: null` DELIBERATELY. If the
        // button only ever consulted that field the assertion below would be
        // satisfied by nothing at all, so this test binds specifically to the
        // component reading `honoured.implemented` — the flag that was already in
        // scope, already false, and already unread.
        expect(payload).toBeDefined();
        expect(
            (payload as { directions: Record<string, { blockedReason: string | null }> })
                .directions.joiner.blockedReason,
        ).toBeNull();

        expect(joiner.querySelector('button')).not.toBeNull();
        expect(within(joiner).getByRole('button', { name: /Widen to Dry run/i })).toBeDisabled();
        // Disabled AND explained. A greyed control with nothing beside it is the
        // failure mode this page exists to avoid.
        expect(within(joiner).getByText(/switched off in this build/i)).toBeInTheDocument();
    });

    it('leaves the leaver widen control enabled in the same render', () => {
        // The half that keeps the previous test honest: a component that disabled
        // every widen button would pass it while breaking the only direction with
        // a runtime behind it.
        render(<WriteLadderClient />);
        expect(
            within(card(/Leavers/i)).getByRole('button', { name: /Widen to Dry run/i }),
        ).toBeEnabled();
    });

    it('refuses the page to an admin who is not an owner', () => {
        permissions = { admin: { tenant_lifecycle: false } };
        render(<IdentityWritePolicyPage />);
        expect(screen.getByText(/Only an owner can/i)).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: /Leavers/i })).not.toBeInTheDocument();
    });
});

describe('identity write ladder — refusals in words, and what Automatic needs (#4874)', () => {
    it('words a dwell refusal from its code, with no stored mode name', () => {
        setPayload(
            state('DRY_RUN', {
                dryRunSince: '2026-10-28T00:00:00Z',
                blockedReason: 'Dry-run has been active for 3 of 7 required days. Re-select DRY_RUN …',
                blocked: { code: 'DWELL', days: 3, required: 7, left: 4 },
                passesInWindow: 2,
            }),
            { dryRunMinPasses: 1 },
        );
        render(<WriteLadderClient />);
        const leaver = card(/Leavers/i);
        expect(within(leaver).getByText(/The dry run has lasted 3 of 7 days\. 4 more to go/)).toBeInTheDocument();
        expect(leaver.textContent).not.toContain('DRY_RUN');
        expect(within(leaver).getByRole('button', { name: /Widen to Automatic/i })).toBeDisabled();
    });

    it('states the pass requirement beside the days, with the count so far', () => {
        setPayload(
            state('DRY_RUN', { dryRunSince: '2026-10-20T00:00:00Z', blocked: null, passesInWindow: 0 }),
            { dryRunMinPasses: 1 },
        );
        render(<WriteLadderClient />);
        expect(
            within(card(/Leavers/i)).getByText(/with at least 1 completed pass in that time.*Completed passes so far: 0/),
        ).toBeInTheDocument();
    });

    it('a too-few-passes refusal says so, before the operator submits', () => {
        setPayload(
            state('DRY_RUN', {
                dryRunSince: '2026-10-20T00:00:00Z',
                blocked: { code: 'TOO_FEW_PASSES', passes: 0, required: 1 },
                passesInWindow: 0,
            }),
            { dryRunMinPasses: 1 },
        );
        render(<WriteLadderClient />);
        expect(within(card(/Leavers/i)).getByText(/has seen 0 completed passes and needs at least 1/)).toBeInTheDocument();
    });

    it('says what Automatic still needs from the connection, and links to Integrations', () => {
        setPayload(state('DRY_RUN', { dryRunSince: '2026-10-20T00:00:00Z', blocked: null, passesInWindow: 3 }));
        render(<WriteLadderClient />);
        const needs = screen.getByTestId('write-ladder-leaver-automatic-needs');
        expect(needs).toHaveTextContent(/exactly one enabled directory connection/);
        expect(within(needs).getByRole('link', { name: 'Integrations' })).toHaveAttribute('href', '/t/acme/admin/integrations');
    });

    it('links each direction to its passes and to the write journal', () => {
        render(<WriteLadderClient />);
        const links = document.getElementById('write-ladder-leaver-links') as HTMLElement;
        expect(within(links).getByRole('link', { name: 'Leaver passes' })).toHaveAttribute('href', '/t/acme/admin/identity-leaver-passes');
        expect(within(links).getByRole('link', { name: 'Identity write journal' })).toHaveAttribute('href', '/t/acme/admin/identity-write-journal');
    });
});

