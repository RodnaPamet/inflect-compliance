/**
 * The windows that change a CRM account or person, rendered: who sees the
 * record is offered as the server decides it. Where the server would refuse
 * the change, the field is off and says why; the rest of the window stays.
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { TooltipProvider } from '@/components/ui/tooltip';
import { AccountFormModal } from '@/app/t/[tenantSlug]/(app)/crm/accounts/AccountFormModal';
import { PersonFormModal } from '@/app/t/[tenantSlug]/(app)/crm/people/PersonFormModal';

const account = { id: 'a-1', name: 'Rila Works', status: 'PROSPECT' as const, visibility: 'TEAM' as const, version: 3 };
const person = { id: 'p-1', fullName: 'Mira Rileva', emailAddress: null, phoneNumber: null, visibility: 'TEAM' as const, version: 2 };
const noop = () => undefined;

const visibilityOf = (kind: 'account' | 'person') => document.getElementById(`crm-${kind}-edit-visibility`) as HTMLButtonElement;

describe('changing who sees a CRM record', () => {
    it('is off with the reason where the server would refuse it, and the name can still be changed', async () => {
        const fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'a-1' }) }));
        global.fetch = fetchMock as unknown as typeof fetch;
        const onDone = jest.fn();
        render(
            <TooltipProvider>
                <AccountFormModal account={account} visibilityLock="OTHERS_DEALS" open onClose={noop} onDone={onDone} />
            </TooltipProvider>,
        );
        expect(visibilityOf('account').disabled).toBe(true);
        expect(screen.getByText('It has an open deal that is not yours, so it stays visible to the team.')).toBeTruthy();
        fireEvent.change(document.getElementById('crm-account-edit-name') as HTMLInputElement, { target: { value: 'Rila Works EOOD' } });
        fireEvent.click(document.getElementById('crm-account-edit-save') as HTMLButtonElement);
        await screen.findByDisplayValue('Rila Works EOOD');
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('/api/t/acme/crm/accounts/a-1');
        expect(JSON.parse(String(init.body))).toEqual({ version: 3, name: 'Rila Works EOOD' });
    });

    it('is offered where the server would take it', () => {
        render(
            <TooltipProvider>
                <AccountFormModal account={account} visibilityLock={null} open onClose={noop} onDone={noop} />
            </TooltipProvider>,
        );
        expect(visibilityOf('account').disabled).toBe(false);
        expect(screen.getByText('A private record is seen only by its owner.')).toBeTruthy();
    });

    it('follows the same answer for a person', () => {
        render(
            <TooltipProvider>
                <PersonFormModal person={person} visibilityLock="NOT_YOURS" open onClose={noop} onDone={noop} />
            </TooltipProvider>,
        );
        expect(visibilityOf('person').disabled).toBe(true);
        expect(screen.getByText('Only its owner can change who sees it.')).toBeTruthy();
    });
});
