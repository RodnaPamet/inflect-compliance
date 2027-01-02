/**
 * The joiner's department map, on the joiner pass report (over
 * `/admin/identity-entitlement-map`).
 *
 *   1. The rules and the fallback group are shown, and an empty map says
 *      what a pass does without one.
 *   2. Adding PUTs the department exactly as typed, and a refusal keeps the
 *      form open with the server's sentence.
 *   3. Removing DELETEs only after the undo window, and Undo sends nothing.
 *   4. The fallback group takes both id and name, and can be removed.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/admin/identity-joiner-passes',
    useSearchParams: () => new URLSearchParams(),
}));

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
            return values ? v.replace(/\{(\w+)\}/g, (m, name) => (name in values ? String(values[name]) : m)) : v;
        };
        t.rich = t;
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
}));

type ToastFactory = (id: number) => React.ReactElement;
const mockCustomToasts: ToastFactory[] = [];
const mockToast = {
    success: jest.fn(),
    error: jest.fn(),
    dismiss: jest.fn(),
    custom: (factory: ToastFactory) => mockCustomToasts.push(factory),
};
jest.mock('sonner', () => ({ toast: mockToast, Toaster: () => null }));

let mapPayload: Record<string, unknown> | undefined;
const mapMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => ({ data: mapPayload, error: undefined, isLoading: !mapPayload, mutate: mapMutate }),
}));

import { DepartmentMapSection } from '@/app/t/[tenantSlug]/(app)/admin/identity-joiner-passes/DepartmentMapSection';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';

const API = '/api/t/acme/admin/identity-entitlement-map';

const RULE = {
    department: 'Engineering',
    groupId: '0f3c-engineering',
    groupName: 'Engineering staff',
    updatedAt: '2026-12-20T09:00:00.000Z',
};

function mockFetch(response: { ok: boolean; error?: string } = { ok: true }) {
    const calls: Array<{ url: string; method?: string; body: unknown }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return { ok: response.ok, json: async () => (response.ok ? {} : { error: { message: response.error } }) } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

const table = () => screen.getByTestId('joiner-department-map-table');

beforeEach(() => {
    jest.clearAllMocks();
    mockCustomToasts.length = 0;
    __resetPendingUndoToastsForTest();
    mapPayload = { rules: [RULE], defaultGroup: { groupId: 'g-all', groupName: 'All staff' } };
});

describe('what is shown', () => {
    it('lists each rule with its group, and the fallback group', () => {
        render(<DepartmentMapSection />);
        expect(within(table()).getByText('Engineering')).toBeInTheDocument();
        expect(within(table()).getByText('Engineering staff')).toBeInTheDocument();
        expect(within(table()).getByText('0f3c-engineering')).toBeInTheDocument();
        expect(screen.getByTestId('joiner-map-fallback')).toHaveTextContent('All staff');
    });

    it('an empty map says every pass refuses, and no fallback says starters are held', () => {
        mapPayload = { rules: [], defaultGroup: null };
        render(<DepartmentMapSection />);
        expect(table()).toHaveTextContent('No department is mapped yet');
        expect(screen.getByTestId('joiner-map-fallback-none')).toHaveTextContent('is held');
    });
});

describe('adding a rule', () => {
    it('PUTs the department exactly as typed', async () => {
        const calls = mockFetch();
        render(<DepartmentMapSection />);
        fireEvent.click(screen.getByTestId('joiner-map-add'));
        fireEvent.change(screen.getByLabelText(/^Department/), { target: { value: ' Sales / EMEA' } });
        fireEvent.change(screen.getByLabelText(/^Group identifier/), { target: { value: ' g-sales ' } });
        await act(async () => {
            fireEvent.click(screen.getByTestId('joiner-map-save'));
        });
        expect(calls).toEqual([
            { url: API, method: 'PUT', body: { department: ' Sales / EMEA', groupId: 'g-sales', groupName: null } },
        ]);
        expect(mapMutate).toHaveBeenCalled();
        expect(screen.queryByTestId('joiner-map-form')).not.toBeInTheDocument();
    });

    it('keeps the form open over a refusal, with the server sentence', async () => {
        mockFetch({ ok: false, error: 'Group is required.' });
        render(<DepartmentMapSection />);
        fireEvent.click(screen.getByTestId('joiner-map-edit'));
        fireEvent.change(screen.getByLabelText(/^Group identifier/), { target: { value: 'g-other' } });
        await act(async () => {
            fireEvent.click(screen.getByTestId('joiner-map-save'));
        });
        expect(screen.getByTestId('joiner-map-form-error')).toHaveTextContent('Group is required.');
    });
});

describe('removing a rule', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('deletes only after the undo window, and adds nothing meanwhile', async () => {
        const calls = mockFetch();
        render(<DepartmentMapSection />);
        fireEvent.click(screen.getByTestId('joiner-map-remove'));
        expect(within(table()).queryByText('Engineering')).not.toBeInTheDocument();
        expect(screen.getByTestId('joiner-map-add')).toBeDisabled();
        expect(calls).toHaveLength(0);
        await act(async () => {
            await jest.advanceTimersByTimeAsync(5_000);
        });
        expect(calls).toEqual([{ url: API, method: 'DELETE', body: { department: 'Engineering' } }]);
    });

    it('undo sends nothing and shows the rule again', async () => {
        const calls = mockFetch();
        render(<DepartmentMapSection />);
        fireEvent.click(screen.getByTestId('joiner-map-remove'));
        const undo = render(mockCustomToasts[0](1));
        fireEvent.click(undo.getByRole('button', { name: 'Undo' }));
        await act(async () => {
            await jest.advanceTimersByTimeAsync(10_000);
        });
        expect(calls).toHaveLength(0);
        expect(within(table()).getByText('Engineering')).toBeInTheDocument();
    });
});

describe('the fallback group', () => {
    it('needs a name as well as an id', async () => {
        const calls = mockFetch();
        mapPayload = { rules: [RULE], defaultGroup: null };
        render(<DepartmentMapSection />);
        fireEvent.click(screen.getByTestId('joiner-map-fallback-edit'));
        fireEvent.change(screen.getByLabelText(/^Group identifier/), { target: { value: 'g-all' } });
        expect(screen.getByTestId('joiner-map-save')).toBeDisabled();
        fireEvent.change(screen.getByLabelText(/^Group name/), { target: { value: 'All staff' } });
        await act(async () => {
            fireEvent.click(screen.getByTestId('joiner-map-save'));
        });
        expect(calls).toEqual([
            { url: `${API}/default`, method: 'PUT', body: { group: { groupId: 'g-all', groupName: 'All staff' } } },
        ]);
    });

    it('is removed by sending no group', async () => {
        const calls = mockFetch();
        render(<DepartmentMapSection />);
        fireEvent.click(screen.getByTestId('joiner-map-fallback-edit'));
        await act(async () => {
            fireEvent.click(screen.getByTestId('joiner-map-fallback-clear'));
        });
        expect(calls).toEqual([{ url: `${API}/default`, method: 'PUT', body: { group: null } }]);
    });
});
