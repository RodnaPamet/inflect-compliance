/**
 * Who approves a bank match (Inflect Business P20): the card on ERP's admin
 * page. It shows the stored choice, saves only a change and names the version
 * it read, and when somebody moved the setting meanwhile it shows how it
 * stands now rather than sending the change again.
 */
import * as React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

jest.mock('next-intl', () => {
    const messages = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const t = (key: string) => `modules.${key}`.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages) ?? key;
    return { useTranslations: () => t, useLocale: () => 'en' };
});
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (...a: unknown[]) => mockApiGet(...a) }));

import { BankMatchApprovalCard } from '@/app/t/[tenantSlug]/(app)/admin/erp/BankMatchApprovalCard';

const URL = '/api/t/acme/admin/erp/bank-match-approval';
const byId = (id: string) => document.getElementById(id) as HTMLElement;
const checked = (value: string) => byId(`erp-bank-match-approval-${value}`).getAttribute('aria-checked') === 'true';
const saveButton = () => byId('erp-bank-match-approval-save') as HTMLButtonElement;
const click = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
let fetchMock: jest.Mock;
const answer = (status: number, body: unknown) =>
    fetchMock.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) } as Response);

beforeEach(() => {
    mockApiGet.mockReset();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

it('starts at two people, saves only a change, and names the version it read', async () => {
    render(<BankMatchApprovalCard initial={{ onePersonMayDecide: false, version: 0 }} />);
    expect([checked('two'), checked('one'), saveButton().disabled]).toEqual([true, false, true]);
    await click(byId('erp-bank-match-approval-one'));
    answer(200, { onePersonMayDecide: true, version: 1 });
    await click(saveButton());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, init.method, JSON.parse(String(init.body))]).toEqual([URL, 'PUT', { onePersonMayDecide: true, expectedVersion: 0 }]);
    expect(byId('erp-bank-match-approval-notice').textContent).toBe('Saved. It applies to every match decided from now on.');
    expect([checked('one'), saveButton().disabled]).toEqual([true, true]);
    // Back again, from the version the save returned.
    await click(byId('erp-bank-match-approval-two'));
    answer(200, { onePersonMayDecide: false, version: 2 });
    await click(saveButton());
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toEqual({ onePersonMayDecide: false, expectedVersion: 1 });
});

it('shows how the setting stands when somebody changed it meanwhile, and sends nothing again', async () => {
    render(<BankMatchApprovalCard initial={{ onePersonMayDecide: true, version: 1 }} />);
    await click(byId('erp-bank-match-approval-two'));
    answer(409, { error: { code: 'CONFLICT', message: 'x', details: { reason: 'ERP_STALE_VERSION' } } });
    mockApiGet.mockResolvedValueOnce({ onePersonMayDecide: true, version: 3 });
    await click(saveButton());
    expect(mockApiGet).toHaveBeenCalledWith(URL);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(checked('one')).toBe(true);
    expect(byId('erp-bank-match-approval-notice').textContent).toBe('Somebody changed this setting meanwhile. This is how it stands now.');
});

it('says a refusal in the server\'s words and keeps the choice', async () => {
    render(<BankMatchApprovalCard initial={{ onePersonMayDecide: false, version: 0 }} />);
    await click(byId('erp-bank-match-approval-one'));
    answer(403, { error: { code: 'FORBIDDEN', message: 'A person has to do this.', details: { reason: 'ERP_PERSON_REQUIRED' } } });
    await click(saveButton());
    expect(byId('erp-bank-match-approval-notice').textContent).toBe('A person has to do this.');
    expect([checked('one'), saveButton().disabled]).toEqual([true, false]);
});

it('both languages hold the same sentences', () => {
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [k] : keys(v as object).map((x) => `${k}.${x}`)));
    expect(keys(bg.modules.erp.bankWork.approvalRule)).toEqual(keys(en.modules.erp.bankWork.approvalRule));
});
