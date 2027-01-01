/**
 * The register of who may file with НАП (P31), rendered over one company.
 *
 *   1. Every service has a line: who files it, with what they sign, until
 *      when, and a plain "nobody" for one without a mandate in force.
 *   2. A list that may have been cut concludes nothing about who is missing.
 *   3. What may be done with a mandate is what the set-up step offers,
 *      through the same dialogs and with the version on screen.
 *   4. Nothing asks for a password, a PIN or a signature.
 *   5. Both languages hold every sentence of the page.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

let mockSearch = '';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/mandates',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme' };
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => (path: string) => `/t/acme${path}`,
        useTenantApiUrl: () => apiUrl,
        useCurrentUserId: () => 'u-ivo',
    };
});

const mockSwrStore = new Map<string, unknown>();
const mockSwrErrors = new Set<string>();
const mockSwrPaths: string[] = [];
const mockMutate = jest.fn();
const mockListeners = new Set<() => void>();
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const react = jest.requireActual('react') as typeof React;
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, redraw] = react.useReducer((n: number) => n + 1, 0);
            react.useEffect(() => {
                mockListeners.add(redraw);
                return () => void mockListeners.delete(redraw);
            }, []);
            const mutate = react.useCallback(
                (next?: unknown) => {
                    mockMutate(path, next);
                    if (path && next !== undefined) {
                        mockSwrStore.set(path, next);
                        mockListeners.forEach((l) => l());
                    }
                    return Promise.resolve();
                },
                [path],
            );
            if (path) mockSwrPaths.push(path);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
                error: path && mockSwrErrors.has(path) ? new Error('refused') : undefined,
                isLoading: false,
                isValidating: false,
                mutate,
            };
        },
    };
});

jest.mock('@/components/ui/user-combobox', () => {
    const members = { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }, { id: 'u-ivo', name: 'Ivo Dimitrov', email: 'ivo@example.test' }] };
    return { useTenantMembers: () => members };
});

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options?: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected(options?.find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, onChange }: { id: string; onChange: (d: Date | null) => void }) => (
        <input data-testid={id} onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00`) : null)} />
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import { MandatesClient } from '@/app/t/[tenantSlug]/(app)/erp/mandates/MandatesClient';
import { MANDATE_STANDINGS, MANDATES_READ_MAX } from '@/lib/erp/mandates-ui';
import { NAP_AUTHORITIES_PATH, NAP_SERVICES, type SetupAuthority } from '@/lib/erp/setup-ui';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const EIK = '123456789';
const mandate = (over: Partial<SetupAuthority> = {}): SetupAuthority =>
    ({
        id: 'n1', taxpayerId: EIK, representativeRef: 'Ledger House', services: ['VAT_RETURN', 'VIES_RETURN'], validFrom: '2026-06-01', validTo: '2027-05-31', state: 'ACTIVE', canActivate: false, credentialKind: 'KEP',
        remindersDue: [], requestedByUserId: 'u-ana', lastCheckedAt: null, lastCheckOutcome: null, version: 3, ...over,
    }) as unknown as SetupAuthority;
const el = (id: string) => document.getElementById(id);
const table = () => within(screen.getByTestId('erp-mandates-table'));
const lines = () => table().getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').slice(0, 5).map((c) => c.textContent));
const press = async (id: string) => act(async () => void fireEvent.click(el(id) as HTMLElement));
const respond = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrErrors.clear();
    mockMutate.mockClear();
    mockSearch = '';
    mockToast.success.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function show(authorities: SetupAuthority[], over: Partial<React.ComponentProps<typeof MandatesClient>> = {}) {
    return render(
        <MandatesClient books={[{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', taxpayerId: EIK, archived: false }]} initialBookId="b1" today="2027-01-01" serverFilters={{}} authorities={authorities} canFile {...over} />,
    );
}

describe('the lines', () => {
    it('say who files each service, with what, until when, and who is missing', () => {
        show([mandate(), mandate({ id: 'n2', services: ['SOCIAL_INSURANCE_DECLARATION'], representativeRef: 'Pay Office', credentialKind: 'PIK', validTo: '2027-01-20', remindersDue: [30] })]);
        expect(lines()).toEqual([
            ['VAT return', 'Ledger House', 'Electronic signature (KEP)', expect.stringContaining('2027'), 'In force'],
            ['VIES statement', 'Ledger House', 'Electronic signature (KEP)', expect.stringContaining('2027'), 'In force'],
            ['Annual tax return', 'Nobody is recorded', '—', '—', 'Nobody'],
            ['Social insurance declarations', 'Pay Office', 'Personal code from the NRA (PIK)', expect.stringContaining('2027'), 'Ends within 30 days'],
            ['SAF-T file', 'Nobody is recorded', '—', '—', 'Nobody'],
            ['Employment register', 'Nobody is recorded', '—', '—', 'Nobody'],
        ]);
        expect(el('erp-mandates-missing')).toHaveTextContent('Nobody may file these now');
        expect(el('erp-mandates-missing')).toHaveTextContent('Annual tax return, SAF-T file, Employment register');
    });

    it('call an old mandate not recorded, never one of the two', () => {
        show([mandate({ credentialKind: null })]);
        expect(lines()[0][2]).toBe(en.modules.erp.setup.napCredential.unknown);
        expect(lines()[0][2]).not.toMatch(/KEP|PIK/);
    });

    it('name nobody missing, and call no service empty, when the list may have been cut', () => {
        show(Array.from({ length: MANDATES_READ_MAX }, (_, i) => mandate({ id: `n${i}`, taxpayerId: i === 0 ? EIK : '999999999' })));
        expect(el('erp-mandates-missing')).toBeNull();
        expect(el('erp-mandates-cut')).toHaveTextContent('Only the 200 mandates that end last are shown');
        expect(lines().map((l) => l[4])).toEqual(['In force', 'In force']);
    });

    it('show what ended only when asked for everything', async () => {
        show([mandate(), mandate({ id: 'n0', state: 'REVOKED', representativeRef: 'Old Office' })]);
        expect(table().queryByText('Old Office')).toBeNull();
        await press('erp-mandates-view-all');
        expect(table().getAllByText('Old Office')).toHaveLength(2);
    });

    it('say the register did not load rather than that nobody may file', () => {
        mockSwrErrors.add(NAP_AUTHORITIES_PATH);
        show([]);
        expect(el('erp-mandates-notice')).toHaveTextContent('The register did not load.');
        expect(el('erp-mandates-missing')).toBeNull();
    });
});

describe('what may be done', () => {
    it('is recorded for this company, with the signature it is made with', async () => {
        show([]);
        await press('erp-mandates-request');
        const kinds = within(screen.getByTestId('erp-setup-nap-credential')).getAllByRole('option').map((o) => o.textContent);
        expect(kinds.slice(1)).toEqual(['Electronic signature (KEP)', 'Personal code from the NRA (PIK)']);
        // Nothing here takes a secret: no password field, and no field for a PIN or a signature.
        expect(document.querySelector('input[type="password"]')).toBeNull();
        const labels = [...document.querySelectorAll('label')].map((l) => l.textContent ?? '');
        expect(labels.length).toBeGreaterThan(3);
        expect(labels.filter((l) => /password|\bPIN\b/i.test(l))).toEqual([]);
    });

    it('ends a mandate by the version on screen', async () => {
        show([mandate()]);
        await act(async () => void fireEvent.click(table().getAllByText('Ledger House')[0]));
        const sheet = screen.getByRole('dialog');
        expect(within(sheet).getByText('Signs with: Electronic signature (KEP)')).toBeInTheDocument();
        await press('erp-setup-nap-revoke-n1');
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-setup-nap-revoke-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [path, init] = fetchMock.mock.calls[0];
        expect(String(path)).toContain(`${NAP_AUTHORITIES_PATH}/n1/revoke`);
        expect(JSON.parse(init.body)).toEqual({ revocationCode: 'MANDATE_ENDED', expectedVersion: 3 });
        expect(mockToast.success).toHaveBeenCalledWith(en.modules.erp.setup.authority.revoked);
    });

    it('is nothing for a reader who files nothing', async () => {
        show([mandate({ state: 'REQUESTED', canActivate: true })], { canFile: false });
        expect(el('erp-mandates-request')).toBeNull();
        await act(async () => void fireEvent.click(table().getAllByText('Ledger House')[0]));
        expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /Ledger House/ })).toBeNull();
    });

    it('is nothing in a closed company', () => {
        show([], { books: [{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', taxpayerId: EIK, archived: true }] });
        expect(el('erp-mandates-request')).toBeNull();
    });
});

it('holds every sentence in both languages', () => {
    const keys = (o: unknown, at = ''): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => keys(v, `${at}.${k}`)) : [at]);
    expect(keys(bg.modules.erp.mandates)).toEqual(keys(en.modules.erp.mandates));
    for (const catalogue of [en, bg]) {
        expect(Object.keys(catalogue.modules.erp.mandates.standing).sort()).toEqual([...MANDATE_STANDINGS].sort());
        expect(Object.keys(catalogue.modules.erp.setup.napService)).toEqual(expect.arrayContaining([...NAP_SERVICES]));
    }
});
