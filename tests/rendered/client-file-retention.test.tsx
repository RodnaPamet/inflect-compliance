/**
 * How long a client's files are kept (Infleqt Audit, owner decision 24): the
 * section on the client workspace's Members page, and what a deleted file
 * looks like on its request, for the firm and for the client.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
}));
jest.mock('next-intl', () => {
    const messages = require('../../messages/en.json');
    /** `{count, plural, one {…} other {…}}` with `#`, which IntlMessageFormat (ESM) would do. */
    const plural = (s: string, values: Record<string, string | number>) =>
        s.replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, name, one, other) =>
            (Number(values[name]) === 1 ? one : other).replace(/#/g, String(values[name])),
        );
    const made = new Map<string, unknown>();
    const make = (ns: string) => (key: string, values: Record<string, string | number> = {}) => {
        const text = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages);
        return typeof text === 'string' ? plural(text, values).replace(/\{(\w+)\}/g, (m, name) => String(values[name] ?? m)) : key;
    };
    return {
        // One function a namespace, as the real hook gives.
        useTranslations: (ns: string) => made.get(ns) ?? made.set(ns, make(ns)).get(ns),
        useLocale: () => 'en',
    };
});
jest.mock('@/lib/tenant-context-provider', () => {
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return { useTenantApiUrl: () => apiUrl };
});

import { ClientFileRetentionSection } from '@/app/t/[tenantSlug]/(app)/admin/members/ClientFileRetentionSection';
import { RequestItemList, type RequestItem } from '@/components/evidence-requests/RequestItemList';
import { RequestTemplateList } from '@/components/evidence-requests/RequestTemplateList';
import { TooltipProvider } from '@/components/ui/tooltip';
import en from '../../messages/en.json';

const m = en.admin.clientPeople.retention;

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let answers: Array<{ status: number; body: unknown }> = [];

/** `answers` are the PUTs' answers in turn; `pastDue` what the preview says. */
function serve(years: number | null, pastDue: { requestFiles: number; evidenceFiles: number }) {
    calls = [];
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? 'GET';
        calls.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const { status, body } =
            method === 'PUT' ? answers.shift()! : { status: 200, body: { years, pastDue: u.includes('?years=') ? pastDue : null } };
        return { ok: status < 400, status, json: async () => body } as Response;
    }) as unknown as typeof fetch;
    render(
        <TooltipProvider>
            <ClientFileRetentionSection />
        </TooltipProvider>,
    );
}

const trigger = () => document.getElementById('client-file-retention-years') as HTMLButtonElement;
const save = () => document.getElementById('client-file-retention-save') as HTMLButtonElement;
const puts = () => calls.filter((c) => c.method === 'PUT').map((c) => c.body);

async function choose(label: string) {
    await waitFor(() => expect(trigger().disabled).toBe(false));
    fireEvent.click(trigger());
    const option = await waitFor(() => {
        const found = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) => o.textContent?.trim() === label);
        if (!found) throw new Error(`no option ${label}`);
        return found;
    });
    fireEvent.click(option);
    await waitFor(() => expect(trigger().textContent).toContain(label));
}

describe('the period on the Members page', () => {
    it('shows the period in force, and saves another when nothing is past it', async () => {
        answers = [{ status: 200, body: { years: 1, changed: true } }];
        serve(5, { requestFiles: 0, evidenceFiles: 0 });
        await waitFor(() => expect(trigger().textContent).toContain('5 years after they were uploaded'));
        expect(save().disabled).toBe(true);
        await choose('1 year after they were uploaded');
        fireEvent.click(save());
        await waitFor(() => expect(puts()).toEqual([{ years: 1, expectedYears: 5 }]));
        expect(await screen.findByText(m.saved)).toBeInTheDocument();
        expect(screen.queryByText(m.confirmTitle)).toBeNull();
    });

    it('says how many files are already past it and saves only once they are confirmed', async () => {
        answers = [
            // One more passed the period while the person was reading.
            { status: 409, body: { error: { message: 'x', details: { reason: 'CLIENT_FILE_RETENTION_NOT_CONFIRMED', pastDue: { requestFiles: 3, evidenceFiles: 1 } } } } },
            { status: 200, body: { years: 3, changed: true } },
        ];
        serve(null, { requestFiles: 2, evidenceFiles: 1 });
        await choose('3 years after they were uploaded');
        fireEvent.click(save());
        await screen.findAllByText(m.confirmTitle);
        expect(document.body.textContent).toContain('2 files on finished requests are already past this period.');
        expect(document.body.textContent).toContain('1 file in the evidence register is already past this period.');
        expect(puts()).toEqual([]);

        fireEvent.click(screen.getByRole('button', { name: m.confirmLabel }));
        await waitFor(() => expect(document.body.textContent).toContain('3 files on finished requests are'));
        fireEvent.click(screen.getByRole('button', { name: m.confirmLabel }));
        await waitFor(() =>
            expect(puts()).toEqual([
                { years: 3, expectedYears: null, confirmed: { requestFiles: 2, evidenceFiles: 1 } },
                { years: 3, expectedYears: null, confirmed: { requestFiles: 3, evidenceFiles: 1 } },
            ]),
        );
    });

    it('shows the period somebody else set meanwhile, with the server’s reason', async () => {
        answers = [{ status: 409, body: { error: { message: 'Somebody changed it.', details: { reason: 'CLIENT_FILE_RETENTION_CHANGED_MEANWHILE', years: 7 } } } }];
        serve(2, { requestFiles: 0, evidenceFiles: 0 });
        await choose(m.none);
        fireEvent.click(save());
        expect(await screen.findByText('Somebody changed it.')).toBeInTheDocument();
        await waitFor(() => expect(trigger().textContent).toContain('7 years'));
        // Removing a period deletes nothing, so nothing is asked first.
        expect(calls.some((c) => c.url.includes('?years='))).toBe(false);
    });
});

describe('a file deleted under the period', () => {
    const item: RequestItem = {
        id: 'i-1', kind: 'FILE', title: 'Leavers 2024', url: null, fileName: 'leavers.xlsx', sizeBytes: null, safety: null,
        addedBy: { id: 'u-1', name: 'Dana CFO' }, createdAt: '2024-03-01T09:00:00.000Z', accepted: false,
    };
    const list = (over: Partial<RequestItem>) =>
        render(<RequestItemList idPrefix="x" items={[{ ...item, ...over }]} downloadHref={() => '/download'} />);

    it('is named with the day for the firm, and not linked', () => {
        list({ fileDeletedAt: '2027-03-02T03:00:00.000Z' });
        expect(screen.getByTestId('request-item-deleted').textContent).toBe('Leavers 2024');
        expect(screen.queryByTestId('request-item-download')).toBeNull();
        expect(document.body.textContent).toMatch(/Deleted on [^,]*2027, at the end of the period/);
        expect(screen.getByText(/leavers\.xlsx/)).toBeInTheDocument();
    });

    it('is said to be no longer kept to the client, with no date', () => {
        list({ fileDeleted: true, canDownload: false });
        expect(screen.queryByTestId('request-item-download')).toBeNull();
        expect(screen.getByText(en.requestItems.deletedForClient)).toBeInTheDocument();
        expect(screen.queryByText(en.requestItems.downloadRestricted)).toBeNull();
        expect(document.body.textContent).not.toContain('Deleted on');
    });

    it('a deleted template keeps its name for the firm', () => {
        render(
            <RequestTemplateList
                idPrefix="x"
                templates={[{ id: 't-1', fileName: 'blank.xlsx', sizeBytes: null, safety: null, fileDeletedAt: '2027-03-02T03:00:00.000Z' }]}
                downloadHref={() => '/download'}
            />,
        );
        expect(screen.getByText('blank.xlsx')).toBeInTheDocument();
        expect(screen.queryByTestId('request-template-download')).toBeNull();
        expect(document.body.textContent).toContain('Deleted on');
    });
});
