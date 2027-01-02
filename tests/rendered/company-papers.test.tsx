/**
 * The company papers page (Inflect Business P38).
 *
 *   1. Whatever the list says, the page says that a finished task is no proof
 *      and that no lawyer has read the list.
 *   2. With nothing set up it offers the one act, and only to whoever may.
 *   3. Setting up never guesses how many people work in the company.
 *   4. What is late comes first, and a paper done with nothing attached says so.
 *   5. A card narrows the list, and a hidden count is not shown as a zero.
 *   6. Saying a paper does not apply needs a reason and names the open task.
 *   7. Archiving asks first.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { CompanyPaperView, CompanyPapersView } from '@/app-layer/usecases/company-papers';
import { COMPANY_PAPERS } from '@/lib/company-papers/catalogue';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/company-papers',
    useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-1' };
    const href = (path: string) => `/t/acme${path}`;
    const api = (path: string) => `/api/t/acme${path}`;
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantContext: () => context, useTenantHref: () => href, useTenantApiUrl: () => api };
});
const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (_path: string, opts: { fallbackData: unknown }) => ({ data: opts.fallbackData, error: undefined, mutate: mockMutate }),
}));
// The people picker is the shared combobox, tested there.
jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: ({ id, selectedId, audience }: { id: string; selectedId: string | null; audience?: string }) => <span data-testid={id} data-audience={audience}>{selectedId}</span>,
}));

import { CompanyPapersClient } from '@/app/t/[tenantSlug]/(app)/company-papers/CompanyPapersClient';

function paper(key: CompanyPaperView['paper'], over: Partial<CompanyPaperView> = {}): CompanyPaperView {
    const listed = COMPANY_PAPERS.find((p) => p.key === key)!;
    return {
        paper: key,
        group: listed.group,
        state: 'ON_TIME',
        standing: 'APPLIES',
        reason: null,
        belowPeople: null,
        open: { taskId: `t-${key}`, key: 'TSK-1', status: 'OPEN', dueOn: '2027-06-01' },
        owner: { userId: 'u-1', name: 'Ana', problem: null },
        last: null,
        rounds: [],
        ...over,
    };
}
const done = { taskId: 't-old', key: 'TSK-9', round: 1, status: 'RESOLVED', dueOn: '2026-12-01', doneOn: '2026-12-20', evidence: 0 };

function view(over: Partial<CompanyPapersView> = {}): CompanyPapersView {
    return {
        version: 'BG/2027.1',
        review: 'NOT_REVIEWED',
        today: '2027-02-01',
        running: true,
        known: true,
        papers: [
            paper('workRules', { last: done, rounds: [done] }),
            paper('whistleblowing', { state: 'NOT_APPLICABLE', standing: 'NOT_APPLICABLE', belowPeople: 50 }),
            paper('riskAssessment', { state: 'OVERDUE', open: { taskId: 't-risk', key: 'TSK-2', status: 'OPEN', dueOn: '2027-01-10' }, owner: { userId: 'u-9', name: 'Boris', problem: 'LEFT' } }),
        ],
        summary: { overdue: 1, dueSoon: 0, withoutOwner: 1, notWatched: 0, doneWithoutEvidence: 1 },
        truncated: false,
        can: { start: true, change: true },
        ...over,
    };
}

const show = (v: CompanyPapersView) => render(<CompanyPapersClient initial={v} currentUserId="u-1" />);
const el = (id: string) => document.getElementById(id);
const rows = () => within(screen.getByTestId('company-papers-table')).getAllByRole('row').slice(1);

const fetchMock = jest.fn();
beforeEach(() => {
    mockMutate.mockClear();
    fetchMock.mockReset().mockResolvedValue({ ok: true, json: () => Promise.resolve({ opened: ['workRules'] }) });
    global.fetch = fetchMock as unknown as typeof fetch;
});
const sent = (i = 0) => ({ url: fetchMock.mock.calls[i][0], ...JSON.parse((fetchMock.mock.calls[i][1].body as string | undefined) ?? '{}') });

it('says what the list does not prove, running or not', () => {
    const words = /does not prove that the law is met\. No lawyer has checked/;
    const { unmount } = show(view());
    expect(el('company-papers-not-proof')).toHaveTextContent(words);
    unmount();
    show(view({ running: false, known: false }));
    expect(el('company-papers-not-proof')).toHaveTextContent(words);
});

it('offers to set the list up, and only to whoever may', () => {
    const { unmount } = show(view({ running: false, known: false }));
    expect(screen.getByTestId('company-papers-start')).toBeInTheDocument();
    expect(el('company-papers-archive')).toBeNull();
    unmount();
    show(view({ running: false, known: false, can: { start: false, change: false } }));
    expect(screen.queryByTestId('company-papers-start')).toBeNull();
});

it('asks how many people work here, and sends nothing without it', async () => {
    show(view({ running: false, known: false }));
    fireEvent.click(screen.getByTestId('company-papers-start'));
    expect(screen.getByTestId('company-papers-owner')).toHaveAttribute('data-audience', 'task-reviewer');
    expect(el('company-papers-people')).toHaveValue('');
    fireEvent.click(el('company-papers-start-confirm')!);
    expect(el('company-papers-start-error')).toHaveTextContent('whole number');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(el('company-papers-people')!, { target: { value: '12' } });
    await act(async () => fireEvent.click(el('company-papers-start-confirm')!));
    expect(sent()).toEqual({ url: '/api/t/acme/company-papers', ownerUserId: 'u-1', people: 12 });
    expect(mockMutate).toHaveBeenCalled();
});

it('puts what is late first, and says when nothing was attached or the owner left', () => {
    show(view());
    const [first, second, third] = rows();
    expect(first).toHaveTextContent(/Workplace risk assessment.*Overdue.*Boris \(left\)/);
    expect(second).toHaveTextContent(/Internal work rules.*On schedule.*no evidence/);
    expect(third).toHaveTextContent(/Internal channel.*Does not apply/);
});

it('narrows by a card, and leaves out a count the reader may not see', () => {
    const { unmount } = show(view());
    fireEvent.click(screen.getByText('Done without evidence'));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('Internal work rules');
    unmount();
    show(view({ summary: { ...view().summary, doneWithoutEvidence: null } }));
    expect(screen.queryByText('Done without evidence')).toBeNull();
});

it('shows where a paper comes from and how surely, and records why it does not apply', async () => {
    show(view());
    fireEvent.click(rows()[1]);
    const sheet = await waitFor(() => el('company-paper-sheet')!);
    expect(sheet).toHaveTextContent(/Кодекс на труда, чл\. 181.*read in the act/);
    expect(sheet).toHaveTextContent('The period is our suggestion');
    expect(sheet).toHaveTextContent(/TSK-9.*no evidence.*late/);
    expect(el('company-paper-open-task')).toHaveAttribute('href', '/t/acme/tasks/t-workRules');

    fireEvent.click(el('company-paper-standing')!);
    expect(el('company-paper-standing-save')).toBeDisabled();
    fireEvent.change(el('company-paper-reason')!, { target: { value: 'No staff' } });
    await act(async () => fireEvent.click(el('company-paper-standing-save')!));
    expect(sent()).toEqual({ url: '/api/t/acme/company-papers/workRules/standing', standing: 'NOT_APPLICABLE', taskId: 't-workRules', dueOn: '2028-02-01', reason: 'No staff' });
});

it('names the papers nothing would remind anybody of, and opens just those', async () => {
    const v = view();
    show({ ...v, papers: [...v.papers, paper('privacyNotices', { state: 'NO_TASK', open: null, owner: null })], summary: { ...v.summary, notWatched: 1 } });
    expect(el('company-papers-not-watched')).toHaveTextContent('no open task or no date');
    fireEvent.click(el('company-papers-open-missing')!);
    fireEvent.change(el('company-papers-people')!, { target: { value: '3' } });
    await act(async () => fireEvent.click(el('company-papers-start-confirm')!));
    expect(sent()).toMatchObject({ papers: ['privacyNotices'] });
});

it('archives only once the person has said so', async () => {
    show(view());
    fireEvent.click(el('company-papers-archive')!);
    expect(fetchMock).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('all evidence stay');
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Archive list' })));
    expect(sent().url).toBe('/api/t/acme/company-papers/archive');
});

it('keeps showing what was done once the list was taken down, and offers it again', () => {
    show(view({ running: false, known: true }));
    expect(el('company-papers-not-running')).toHaveTextContent('nothing will remind you');
    expect(el('company-papers-start-again')).toBeInTheDocument();
    expect(el('company-papers-export')).toBeInTheDocument();
    expect(el('company-papers-archive')).toBeNull();
    expect(rows()).toHaveLength(3);
});
