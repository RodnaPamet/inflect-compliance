/**
 * ERP's second approver, the switch (Inflect Business P16.H), rendered.
 *
 *   Off        says one person approves, and how many people here can.
 *   Turning on asks first, saying it is for good, and sends nothing until
 *              it is confirmed.
 *   On         offers no way back.
 *   Too few    warns before and in the confirmation.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
            if (typeof v !== 'string') return key;
            for (const [p, val] of Object.entries(params ?? {})) v = (v as string).split(`{${p}}`).join(String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/erp',
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantApiUrl: () => apiUrl };
});

import { CorrectionApprovalClient } from '@/app/t/[tenantSlug]/(app)/admin/erp/CorrectionApprovalClient';
import type { CorrectionApproval } from '@/app/t/[tenantSlug]/(app)/admin/erp/correction-approval-ui';

const OFF: CorrectionApproval = { required: false, turnedOnAt: null, approvers: 4, approversWanted: 3 };
const ON: CorrectionApproval = { ...OFF, required: true, turnedOnAt: '2026-12-22T09:00:00.000Z' };

const fetchMock = jest.fn();
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});

const turnOnButton = () => document.getElementById('erp-correction-approval-turn-on');

async function openAndConfirm() {
    fireEvent.click(turnOnButton()!);
    const dialog = await screen.findByRole('dialog');
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on for good' }));
    });
    return dialog;
}

describe('the second approver switch', () => {
    it('is off until confirmed, sends that it is permanent, and then offers no way back', async () => {
        fetchMock.mockResolvedValue(answer(200, { ...ON, replayed: false }));
        render(<CorrectionApprovalClient initial={OFF} />);
        expect(document.getElementById('erp-correction-approval-state')!.textContent).toContain('One person approves a correction');
        expect(document.getElementById('erp-correction-approval-approvers')!.textContent).toContain('4');
        expect(document.getElementById('erp-correction-approval-few')).toBeNull();

        await openAndConfirm();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('/api/t/acme/admin/erp/correction-approval');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual({ permanent: true });
        expect(document.getElementById('erp-correction-approval-state')!.textContent).toContain('Two people approve a correction');
        expect(turnOnButton()).toBeNull();
    });

    it('stays off and says why when the server refuses', async () => {
        fetchMock.mockResolvedValue(answer(403, { error: { message: 'Not allowed here.', details: { reason: 'ERP_ACCOUNTING_APPROVE_REQUIRED' } } }));
        render(<CorrectionApprovalClient initial={OFF} />);
        await openAndConfirm();
        expect(document.getElementById('erp-correction-approval-notice')!.textContent).toContain('Not allowed here.');
        expect(turnOnButton()).not.toBeNull();
    });

    it('warns on the page and in the confirmation when too few people can approve', async () => {
        render(<CorrectionApprovalClient initial={{ ...OFF, approvers: 2 }} />);
        expect(document.getElementById('erp-correction-approval-few')!.textContent).toContain('fewer than 3');
        fireEvent.click(turnOnButton()!);
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('People whose role can approve here: 2; at least 3 are needed');
        expect(dialog.textContent).toContain('Nobody can turn this off again');
    });

    it('shows when it was turned on, and still warns of too few people', () => {
        render(<CorrectionApprovalClient initial={{ ...ON, approvers: 1 }} />);
        expect(document.getElementById('erp-correction-approval-state')!.textContent).toContain('2026');
        expect(document.getElementById('erp-correction-approval-few')!.textContent).toContain('Give another member a role');
        expect(turnOnButton()).toBeNull();
    });
});
