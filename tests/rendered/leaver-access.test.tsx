/**
 * What the dialogs say before a membership ends, and the list of what people
 * who have left still have (owner decisions, 2026-12-29).
 *
 * A dialog says what stops and what goes on from the server's answer, and says
 * neither "nothing" nor a part while it is reading or when it cannot.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';

import { catalogValue } from '../helpers/catalog-translator';
import { LeaverAccessNotice } from '@/components/members/LeaverAccessNotice';
import { LeftBehindAccess } from '@/components/members/LeftBehindAccess';
import { STAYING_KINDS, STOPPING_KINDS, type LeaverAccessPreview, type LeftBehind } from '@/lib/leaver-access/kinds';
import { memberPreviewPaths, mergePreviews } from '@/lib/leaver-access/preview';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';

const mockLocale: { current: 'en' | 'bg' } = { current: 'en' };
// next-intl is ESM, which Jest cannot parse: the catalogues' own texts, with
// the flat one/other plurals these sentences use.
jest.mock('next-intl', () => {
    const say = (key: string, values: Record<string, string | number> = {}) =>
        catalogValue(mockLocale.current, key)
            .replace(/\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g, (_, name: string, one: string, other: string) =>
                (values[name] === 1 ? one : other).replace('#', String(values[name])))
            .replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
    const translators = new Map<string, unknown>();
    return {
        useTranslations: (ns: string) => {
            if (!translators.has(ns)) translators.set(ns, (key: string, values?: Record<string, string | number>) => say(`${ns}.${key}`, values));
            return translators.get(ns);
        },
        useLocale: () => mockLocale.current,
    };
});
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), prefetch: jest.fn() }), usePathname: () => '/t/acme/admin/members' }));

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as never;
});

const words = (node: React.ReactElement, locale: 'en' | 'bg' = 'en') => {
    mockLocale.current = locale;
    return render(node);
};

const PREVIEW: LeaverAccessPreview = {
    people: 1,
    stops: [
        { kind: 'API_KEY', count: 17, names: ['Backup', 'Nightly', 'Reports', 'Sales', 'Stock'] },
        { kind: 'AUDIT_PACK_LINK', count: 1, names: ['Year end'] },
        { kind: 'QUOTE_LINK', count: 2, names: [] },
    ],
    staying: [{ kind: 'SCIM_TOKEN', count: 1, names: ['Okta'] }],
};

describe('what stops when somebody leaves', () => {
    it('is said by name, short, with how many more', async () => {
        fetchMock.mockResolvedValue(json(PREVIEW));
        words(<LeaverAccessNotice urls={['/a']} />);
        const stops = await screen.findByTestId('leaver-access-stops');
        expect(within(stops).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            '17 API keys: Backup, Nightly, Reports, Sales, Stock and 12 more',
            '1 shared audit pack link: Year end',
            '2 links to quotes sent to customers',
        ]);
        expect(stops).toHaveTextContent('Coming back does not restore them');
        expect(screen.getByTestId('leaver-access-staying')).toHaveTextContent('1 directory sync (SCIM) token: Okta');
    });

    it('holds the button while it reads, and says it is reading rather than nothing', async () => {
        let answer: (r: Response) => void = () => {};
        fetchMock.mockReturnValue(new Promise<Response>((resolve) => { answer = resolve; }));
        const onChecking = jest.fn();
        words(<LeaverAccessNotice urls={['/a']} onChecking={onChecking} />);
        expect(screen.getByTestId('leaver-access-checking')).toBeInTheDocument();
        expect(screen.queryByTestId('leaver-access-none')).toBeNull();
        expect(onChecking).toHaveBeenLastCalledWith(true);
        await act(async () => answer(json({ people: 1, stops: [], staying: [] })));
        expect(screen.getByTestId('leaver-access-none')).toBeInTheDocument();
        expect(onChecking).toHaveBeenLastCalledWith(false);
    });

    it('says so when it cannot be read, lets the act go on, and reads again when asked', async () => {
        fetchMock.mockResolvedValueOnce(json({ error: { code: 'INTERNAL', message: 'no' } }, 500));
        const onChecking = jest.fn();
        words(<LeaverAccessNotice urls={['/a']} onChecking={onChecking} />);
        expect(await screen.findByRole('alert')).toHaveTextContent('still stop when you continue');
        expect(screen.queryByTestId('leaver-access-none')).toBeNull();
        expect(onChecking).toHaveBeenLastCalledWith(false);
        fetchMock.mockResolvedValueOnce(json(PREVIEW));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('leaver-access')).toBeInTheDocument();
    });

    it('is one answer for a selection asked in parts, and none when a part is missing', async () => {
        const ids = Array.from({ length: 230 }, (_, i) => `m${i}`);
        const paths = memberPreviewPaths(ids);
        expect(paths).toHaveLength(3);
        expect(paths.flatMap((p) => new URLSearchParams(p.split('?')[1]).getAll('membershipId'))).toEqual(ids);
        const both = mergePreviews([PREVIEW, PREVIEW]);
        expect(both.people).toBe(2);
        expect(both.stops[0]).toMatchObject({ kind: 'API_KEY', count: 34 });
        expect(both.stops[0]!.names).toHaveLength(5);

        fetchMock.mockResolvedValueOnce(json(PREVIEW)).mockResolvedValueOnce(json({}, 500));
        words(<LeaverAccessNotice urls={['/a', '/b']} />);
        expect(await screen.findByTestId('leaver-access-unread')).toBeInTheDocument();
    });

    it.each(['en', 'bg'] as const)('has words for every kind in %s, one and many', async (locale) => {
        const group = (count: number) => (kind: (typeof STOPPING_KINDS)[number] | (typeof STAYING_KINDS)[number]) => ({ kind, count, names: [] });
        for (const count of [1, 3]) {
            fetchMock.mockResolvedValueOnce(json({ people: 1, stops: STOPPING_KINDS.map(group(count)), staying: STAYING_KINDS.map(group(count)) }));
            const { unmount } = words(<LeaverAccessNotice urls={['/a']} />, locale);
            await screen.findByTestId('leaver-access');
            const lines = screen.getAllByRole('listitem').map((li) => li.textContent!);
            expect(lines).toHaveLength(STOPPING_KINDS.length + STAYING_KINDS.length);
            for (const line of lines) expect([line, Number.parseInt(line, 10)]).toEqual([line, count]);
            unmount();
        }
    });
});

// ── The list ─────────────────────────────────────────────────────────────

const item = (n: number, over: Partial<LeftBehind['items'][number]> = {}): LeftBehind['items'][number] => ({
    id: `i${n}`, kind: 'API_KEY', name: `Key ${n}`, madeBy: { id: 'u', name: 'Mira Petrova' }, createdAt: '2026-05-03T08:00:00.000Z', lastUsedAt: null, parentId: null, canStop: true, ...over,
});

function list(role: 'ADMIN' | 'EDITOR' = 'ADMIN', onRevoked?: () => void) {
    const value = { userId: 'viewer', tenantId: 't', tenantSlug: 'acme', role, appPermissions: getPermissionsForRole(role) };
    return words(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider value={value as never}>
                <LeftBehindAccess onRevoked={onRevoked} />
            </TenantProvider>
        </SWRConfig>,
    );
}

describe('what people who have left still have', () => {
    it('is absent when there is nothing, and never asked for by somebody who may not see it', async () => {
        fetchMock.mockResolvedValue(json({ items: [], truncated: false }));
        const { container } = list();
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
        fetchMock.mockClear();
        list('EDITOR');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('says who made each and when it was used, and shows the rest when asked', async () => {
        fetchMock.mockResolvedValue(json({ items: [item(1, { lastUsedAt: '2026-06-04T08:00:00.000Z' }), item(2, { madeBy: { id: 'x', name: null } }), item(3), item(4), item(5)], truncated: false }));
        list();
        const first = await screen.findByTestId('left-behind-i1');
        expect(first).toHaveTextContent('API key: Key 1');
        expect(first).toHaveTextContent(/Made by Mira Petrova on .*2026, last used .*2026/);
        expect(screen.getByTestId('left-behind-i2')).toHaveTextContent('somebody whose name is not kept');
        expect(screen.queryByTestId('left-behind-i4')).toBeNull();
        fireEvent.click(screen.getByTestId('left-behind-all'));
        expect(screen.getByTestId('left-behind-i5')).toBeInTheDocument();
    });

    it.each([
        ['API_KEY', 'DELETE', '/api/t/acme/admin/api-keys/i1', undefined],
        ['AUDIT_PACK_LINK', 'POST', '/api/t/acme/audits/packs/pack?action=revoke-share', { shareId: 'i1' }],
        ['INVITATION', 'DELETE', '/api/t/acme/admin/invites/i1', undefined],
        ['SCIM_TOKEN', 'DELETE', '/api/t/acme/admin/scim', { tokenId: 'i1' }],
        ['DEVICE_TOKEN', 'DELETE', '/api/t/acme/admin/device-tokens/i1', undefined],
        ['SUPPLIER_LINK', 'POST', '/api/t/acme/vendor-assessment-reviews/i1/revoke', {}],
        ['HOST_CONSUMER', 'POST', '/api/t/acme/admin/a2a/host-consumers/i1?action=revoke', {}],
    ] as const)('stops a %s through its own act, once asked', async (kind, method, url, body) => {
        fetchMock.mockResolvedValue(json({ items: [item(1, { kind, parentId: kind === 'AUDIT_PACK_LINK' ? 'pack' : null })], truncated: false }));
        const onRevoked = jest.fn();
        list('ADMIN', onRevoked);
        fireEvent.click(within(await screen.findByTestId('left-behind-i1')).getByRole('button'));
        expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
        fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
        await waitFor(() => expect(onRevoked).toHaveBeenCalled());
        const [calledUrl, init] = fetchMock.mock.calls.find(([, i]) => i?.method === method)!;
        expect(calledUrl).toBe(url);
        expect(init.body ? JSON.parse(init.body) : undefined).toEqual(body);
    });

    it('opens the page of one it cannot stop, and offers nothing it may not do', async () => {
        fetchMock.mockResolvedValue(json({ items: [item(1, { kind: 'PUBLIC_LINK', name: null, canStop: false }), item(2, { canStop: false })], truncated: false }));
        list();
        const link = within(await screen.findByTestId('left-behind-i1')).getByRole('link');
        expect(link).toHaveAttribute('href', '/t/acme/admin/pm/public-links');
        expect(within(screen.getByTestId('left-behind-i2')).queryByRole('button')).toBeNull();
    });

    it('says when the act was refused, and when the list cannot be read', async () => {
        fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
            init?.method === 'DELETE' ? json({ error: { code: 'FORBIDDEN', message: 'Not yours to stop.' } }, 403) : json({ items: [item(1)], truncated: false }));
        const { unmount } = list();
        fireEvent.click(within(await screen.findByTestId('left-behind-i1')).getByRole('button'));
        fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
        expect(await screen.findByText('Not yours to stop.')).toBeInTheDocument();
        unmount();
        fetchMock.mockReset().mockResolvedValue(json({ error: { code: 'INTERNAL', message: 'no' } }, 500));
        list();
        expect(await screen.findByTestId('left-behind-unread')).toHaveTextContent('could not check');
    });
});
