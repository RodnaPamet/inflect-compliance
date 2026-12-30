/**
 * The PM module's checklists and a record's check card in the browser
 * (Islestone module A33c; Islestone's `tests/rendered/checklists.test.tsx` and
 * `checklist-record.test.tsx`, same licensor, without a result's files):
 *
 *   1. The list with each checklist's scope and version; "Checklist" only
 *      where the server offers it.
 *   2. The editor's sections and checks, moved with "Move up" and "Move down"
 *      and announced; a save naming the version it was based on, keys kept,
 *      and saying which version it wrote; read-only for a viewer the server
 *      does not let change it. Who is sent its completed records (A33e): a list
 *      chosen, cleared, and one archived since said to be so.
 *   3. The three results as large radio buttons, saved as they are chosen; a
 *      Fail that needs a work item opens the dialog instead of saving; what a
 *      result still owes is listed; another person's result met by this
 *      person's choice is shown with both, never overwritten; a read-only card
 *      offers no change.
 *   4. The same card in Bulgarian.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/checklists',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ada' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import { ChecklistEditor } from '@/components/pm/checklists/ChecklistEditor';
import { ChecklistsView } from '@/components/pm/checklists/ChecklistsView';
import { CheckCard, type CheckCardProps } from '@/components/pm/checklists/record/CheckCard';
import { TooltipProvider } from '@inflect/ui/components/ui/tooltip';
import type { ChecklistRecordCheckData, ChecklistRecordResultData } from '@/lib/pm/checklists/record-types';
import type { ChecklistData, ChecklistSummary } from '@/lib/pm/checklists/types';
import type { RecipientListData } from '@/lib/pm/recipient-lists/types';

const SUMMARY: ChecklistSummary = {
    id: 'cl-1',
    projectId: null,
    name: 'Opening',
    currentVersionNumber: 3,
    recipientListId: null,
    archived: false,
    createdByUserId: 'u-ada',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
};
const PROJECT_ONE: ChecklistSummary = { ...SUMMARY, id: 'cl-2', projectId: 'proj-1', name: 'Handover', currentVersionNumber: 1 };
const CHECKLIST: ChecklistData = {
    ...SUMMARY,
    current: {
        number: 3,
        name: 'Opening',
        description: null,
        contentHash: 'a'.repeat(64),
        createdByUserId: 'u-ada',
        createdAt: '2026-12-01T10:00:00.000Z',
        sections: [
            {
                sectionKey: 's1',
                title: 'Outside',
                signOffRequired: false,
                defaultSignerUserId: null,
                checks: [
                    { checkKey: 'k1', title: 'Gate locked', guidance: null, evidenceRequired: false, failNeedsWorkItem: false, notApplicableAllowed: true, workItemTypeId: null },
                    { checkKey: 'k2', title: 'Lights on', guidance: 'All four', evidenceRequired: true, failNeedsWorkItem: false, notApplicableAllowed: true, workItemTypeId: null },
                ],
            },
        ],
    },
};
const list = (id: string, name: string, projectId: string | null = null): RecipientListData => ({ id, projectId, name, description: null, archived: false, memberUserIds: ['u-ada'], createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' });
const LISTS = [list('rl-1', 'Site managers'), list('rl-2', 'Depot office', 'proj-1')];
const API = '/api/t/acme/pm';

type Answer = unknown | (() => unknown | Promise<unknown>);
interface Call { method: string; path: string; body: unknown; ifMatch: string | null }
let calls: Call[] = [];

/** `fetch` answered from a table of "METHOD /path"; anything else is a refusal. */
function answers(table: Record<string, Answer>) {
    calls = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const path = url.replace(API, '').split('?')[0]!;
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const key = `${method} ${path}`;
        const found = key in table;
        const held = table[key];
        const body = found ? await (typeof held === 'function' ? (held as () => unknown)() : held) : { error: { code: 'NOT_FOUND', message: `no answer for ${key}` } };
        const text = JSON.stringify(body);
        return { ok: found, status: found ? 200 : 404, url, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
}

const reads = (): Record<string, Answer> => ({
    'GET /checklists': [SUMMARY, PROJECT_ONE],
    'GET /recipient-lists': LISTS,
    'GET /checklists/cl-1': CHECKLIST,
    'GET /checklists/cl-1/versions': [{ number: 3, name: 'Opening', contentHash: 'a'.repeat(64), sectionCount: 1, checkCount: 2, createdByUserId: 'u-ada', createdAt: '2026-12-01T10:00:00.000Z' }],
});

const page = (ui: React.ReactElement) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TooltipProvider>{ui}</TooltipProvider>
        </SWRConfig>,
    );

beforeEach(() => {
    mockLocale = 'en';
    mockToast.success.mockReset();
    mockToast.error.mockReset();
});

describe('the Checklists page', () => {
    it('lists each checklist with its scope and version, and offers a new one when the server does', async () => {
        answers(reads());
        page(<ChecklistsView scope={{ kind: 'all' }} tabsBase="/pm/checklists" title="Checklists" description="d" projects={[{ id: 'proj-1', name: 'Depot', keyPrefix: 'DEP' }]} newHref="/pm/checklists/new" />);
        expect(await screen.findByRole('link', { name: 'Opening' })).toHaveAttribute('href', '/t/acme/pm/checklists/cl-1');
        expect(screen.getByText('Depot')).toBeInTheDocument();
        expect(screen.getByText('Version 3')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Checklist' })).toBeInTheDocument();
    });

    it('offers no new checklist when the server does not', async () => {
        answers(reads());
        page(<ChecklistsView scope={{ kind: 'all' }} tabsBase="/pm/checklists" title="Checklists" description="d" />);
        await screen.findByRole('link', { name: 'Opening' });
        expect(screen.queryByRole('button', { name: 'Checklist' })).toBeNull();
    });
});

describe('the checklist editor', () => {
    it('moves a check, announces it, and saves the next version with the keys kept and If-Match', async () => {
        const saved: ChecklistData = { ...CHECKLIST, currentVersionNumber: 4, current: { ...CHECKLIST.current, number: 4 } };
        answers({ ...reads(), 'PUT /checklists/cl-1': { checklist: saved, versionSaved: true } });
        const { container } = page(<ChecklistEditor initial={CHECKLIST} project={null} canManage types={[]} />);
        expect(await screen.findByRole('textbox', { name: 'Check 1' })).toHaveValue('Gate locked');
        fireEvent.click(screen.getByRole('button', { name: 'Move down: check 1' }));
        expect(screen.getByRole('status')).toHaveTextContent('Check "Gate locked" moved to position 2 of 2.');
        expect(screen.getByRole('textbox', { name: 'Check 1' })).toHaveValue('Lights on');
        fireEvent.click(screen.getByRole('button', { name: 'Save as a new version' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Saved as version 4. Checklist records already started stay on version 3 until someone moves them.'));
        const put = calls.find((c) => c.method === 'PUT')!;
        expect(put.ifMatch).toBe('"3"');
        const body = put.body as { sections: Array<{ sectionKey: string; checks: Array<{ checkKey: string }> }> };
        expect(body.sections[0]!.sectionKey).toBe('s1');
        expect(body.sections[0]!.checks.map((c) => c.checkKey)).toEqual(['k2', 'k1']);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('adds a section with one check, sent without keys', async () => {
        answers({ ...reads(), 'PUT /checklists/cl-1': { checklist: CHECKLIST, versionSaved: false } });
        page(<ChecklistEditor initial={CHECKLIST} project={null} canManage types={[]} />);
        await screen.findByRole('textbox', { name: 'Section 1' });
        fireEvent.click(screen.getByRole('button', { name: 'Section' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Section 2' }), { target: { value: 'Inside' } });
        fireEvent.change(screen.getAllByRole('textbox', { name: 'Check 1' })[1]!, { target: { value: 'Alarm set' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save as a new version' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Nothing in the checklist changed: version 3 stays current.'));
        const body = calls.find((c) => c.method === 'PUT')!.body as { sections: Array<{ sectionKey?: string; title: string; checks: Array<{ checkKey?: string; title: string }> }> };
        expect(body.sections[1]).toMatchObject({ title: 'Inside', checks: [{ title: 'Alarm set' }] });
        expect(body.sections[1]!.sectionKey).toBeUndefined();
        expect(body.sections[1]!.checks[0]!.checkKey).toBeUndefined();
    });

    it("shows the checklist archived from the archive's answer, before the re-read comes back", async () => {
        let release: (v: ChecklistData) => void = () => undefined;
        const later = new Promise<ChecklistData>((resolve) => { release = resolve; });
        let count = 0;
        answers({
            ...reads(),
            'GET /checklists/cl-1': () => (++count === 1 ? CHECKLIST : later),
            'POST /checklists/cl-1/archive': { ...SUMMARY, archived: true },
        });
        page(<ChecklistEditor initial={CHECKLIST} project={null} canManage types={[]} />);
        await screen.findByRole('textbox', { name: 'Check 1' });
        await waitFor(() => expect(count).toBe(1));
        fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
        const confirm = await screen.findByRole('button', { name: 'Archive checklist' });
        await act(async () => void fireEvent.click(confirm));
        expect(await screen.findByText('This checklist is archived: restore it to change it.')).toBeInTheDocument();
        expect(calls.filter((c) => c.method === 'POST' && c.path === '/checklists/cl-1/archive')).toHaveLength(1);
        await act(async () => release({ ...CHECKLIST, archived: true }));
    });

    it('lets a check ask for evidence only where files can be attached, and always lets it stop asking', async () => {
        answers(reads());
        const { unmount } = page(<ChecklistEditor initial={CHECKLIST} project={null} canManage types={[]} />);
        await screen.findByRole('textbox', { name: 'Check 1' });
        expect(screen.getAllByRole('switch', { name: 'Evidence needed' })).toHaveLength(1);
        unmount();
        page(<ChecklistEditor initial={CHECKLIST} project={null} canManage files types={[]} />);
        await screen.findByRole('textbox', { name: 'Check 1' });
        expect(screen.getAllByRole('switch', { name: 'Evidence needed' })).toHaveLength(2);
    });

    it('names the recipient list its completed records are sent to, and saves no version for it (A33e)', async () => {
        const saved = { ...CHECKLIST, recipientListId: 'rl-2' };
        answers({ ...reads(), 'PUT /checklists/cl-1': { checklist: saved, versionSaved: false } });
        page(<ChecklistEditor initial={CHECKLIST} project={{ id: 'proj-1', name: 'Depot', keyPrefix: 'DEP', archived: false }} canManage types={[]} />);
        const picker = await screen.findByRole('combobox', { name: 'Recipient list' });
        expect(picker).toHaveTextContent('No recipient list');
        expect(screen.queryByRole('button', { name: 'Clear the recipient list' })).toBeNull();
        fireEvent.click(picker);
        fireEvent.click(await screen.findByRole('option', { name: 'Depot office' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save as a new version' }));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Recipient list saved. Version 3 of the checklist stays current.'));
        expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ recipientListId: 'rl-2' });
    });

    it('says that a list archived since is no longer used, and clears it', async () => {
        const gone = { ...CHECKLIST, recipientListId: 'rl-9' };
        answers({ ...reads(), 'GET /checklists/cl-1': gone, 'PUT /checklists/cl-1': { checklist: CHECKLIST, versionSaved: false } });
        page(<ChecklistEditor initial={gone} project={null} canManage types={[]} />);
        const picker = await screen.findByRole('combobox', { name: 'Recipient list' });
        expect(picker).toHaveTextContent('A list that is no longer used');
        fireEvent.click(screen.getByRole('button', { name: 'Clear the recipient list' }));
        expect(picker).toHaveTextContent('No recipient list');
        fireEvent.click(screen.getByRole('button', { name: 'Save as a new version' }));
        await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ recipientListId: null }));
    });

    it('names a suggested signer who has no seat, to a reader too, and saves them with the next version (8.1d)', async () => {
        const [section] = CHECKLIST.current.sections;
        const signed: ChecklistData = { ...CHECKLIST, projectId: 'proj-1', current: { ...CHECKLIST.current, sections: [{ ...section!, signOffRequired: true, defaultSignerUserId: 'u-late' }] } };
        answers({
            ...reads(),
            'GET /checklists/cl-1': signed,
            'GET /members': [{ id: 'u-ada', name: 'Ada', email: 'ada@example.com' }, { id: 'u-late', name: 'Late', email: 'late@example.com', away: 'NO_SEAT' }],
            'PUT /checklists/cl-1': { checklist: signed, versionSaved: true },
        });
        const { unmount } = page(<ChecklistEditor initial={signed} project={{ id: 'proj-1', name: 'Islands', keyPrefix: 'ISL', archived: false }} canManage={false} types={[]} />);
        expect(await screen.findByText('Late (no seat)')).toBeInTheDocument();
        unmount();
        page(<ChecklistEditor initial={signed} project={{ id: 'proj-1', name: 'Islands', keyPrefix: 'ISL', archived: false }} canManage types={[]} />);
        expect(await screen.findByText('Late (no seat)')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('textbox', { name: 'Check 1' }), { target: { value: 'Gate locked twice' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save as a new version' }));
        await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ sections: [{ defaultSignerUserId: 'u-late' }] }));
    });

    it('is read-only for a viewer the server does not let change it', async () => {
        answers(reads());
        page(<ChecklistEditor initial={CHECKLIST} project={null} canManage={false} types={[]} />);
        expect(await screen.findByRole('textbox', { name: 'Check 1' })).toBeDisabled();
        expect(screen.getByText('You can read this checklist but not change it.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Save as a new version' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Move check/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
        expect(await screen.findByText('Version 3: Opening')).toBeInTheDocument();
    });
});

const CHECK: ChecklistRecordCheckData = {
    id: 'chk-1',
    checkKey: 'k1',
    title: 'Keys returned',
    guidance: 'Count them against the log.',
    evidenceRequired: false,
    failNeedsWorkItem: false,
    notApplicableAllowed: true,
    workItemTypeId: null,
    result: null,
};
const RESULT: ChecklistRecordResultData = {
    id: 'res-1',
    value: 'PASSED',
    remark: null,
    workItem: null,
    workItemOpenedHere: false,
    recordedByUserId: 'u-ada',
    recordedAt: '2027-01-13T10:00:00.000Z',
    version: 1,
    evidence: { available: 0, checking: 0, held: 0 },
    gaps: [],
};

function card(over: Partial<CheckCardProps> = {}) {
    const props: CheckCardProps = {
        recordId: 'rec-1',
        files: false,
        check: CHECK,
        readOnly: false,
        saving: false,
        retrying: false,
        conflict: null,
        nameOf: (id) => (id === 'u-ada' ? 'Ada' : 'Former member'),
        onSave: jest.fn(),
        onFailureItem: jest.fn(),
        onKeepTheirs: jest.fn(),
        ...over,
    };
    return { ...page(<ul><CheckCard {...props} /></ul>), props };
}

describe("a record's check card", () => {
    it('offers the three results and saves the one chosen, with no remark on a first answer', async () => {
        const { props, container } = card();
        const group = screen.getByRole('radiogroup', { name: 'Result of Keys returned' });
        expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Passed', 'Failed', 'Not applicable']);
        fireEvent.click(within(group).getByRole('radio', { name: 'Passed' }));
        expect(props.onSave).toHaveBeenCalledWith({ value: 'PASSED' });
        expect(await axe(container)).toHaveNoViolations();
    });

    it('leaves out Not applicable where the check forbids it', () => {
        card({ check: { ...CHECK, notApplicableAllowed: false } });
        expect(screen.queryByRole('radio', { name: 'Not applicable' })).toBeNull();
    });

    it("opens the failure item's dialog for a Fail that needs a work item, and saves nothing yet", () => {
        const { props } = card({ check: { ...CHECK, failNeedsWorkItem: true } });
        expect(screen.getByText('A Fail opens a work item')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', { name: 'Failed' }));
        expect(props.onFailureItem).toHaveBeenCalledWith(null);
        expect(props.onSave).not.toHaveBeenCalled();
    });

    it('shows who recorded a result and what it still owes', async () => {
        const { container } = card({ check: { ...CHECK, failNeedsWorkItem: true, result: { ...RESULT, value: 'FAILED', gaps: ['WORK_ITEM_REQUIRED'] } } });
        expect(screen.getByRole('radio', { name: 'Failed' })).toHaveAttribute('aria-checked', 'true');
        expect(within(screen.getByRole('list', { name: 'What Keys returned still needs' })).getByText('A failed check needs a work item.')).toBeInTheDocument();
        expect(screen.getByText(/^Ada, /)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('shows a conflict with both values and lets the person keep theirs or use their own', () => {
        const { props } = card({ check: { ...CHECK, result: RESULT }, conflict: { mine: { value: 'FAILED' } } });
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Ada recorded Passed while you chose Failed.');
        fireEvent.click(within(alert).getByRole('button', { name: 'Keep theirs' }));
        expect(props.onKeepTheirs).toHaveBeenCalled();
        fireEvent.click(within(alert).getByRole('button', { name: 'Use mine' }));
        expect(props.onSave).toHaveBeenCalledWith({ value: 'FAILED' });
    });

    it('offers no change when read-only, and shows the remark as text', () => {
        const { props } = card({ readOnly: true, check: { ...CHECK, result: { ...RESULT, remark: '<b>All eight</b> on the hook.' } } });
        expect(screen.getAllByRole('radio').filter((r) => !(r as HTMLButtonElement).disabled)).toEqual([]);
        fireEvent.click(screen.getByRole('radio', { name: 'Failed' }));
        expect(props.onSave).not.toHaveBeenCalled();
        expect(screen.getByText('<b>All eight</b> on the hook.')).toBeInTheDocument();
        expect(screen.queryByRole('textbox')).toBeNull();
    });

    it('says when a result is waiting to be sent again', () => {
        card({ retrying: true });
        expect(screen.getByRole('status')).toHaveTextContent('Not saved yet. Trying again…');
    });

    it('is worded in Bulgarian', () => {
        mockLocale = 'bg';
        card();
        const group = screen.getByRole('radiogroup', { name: 'Резултат от Keys returned' });
        expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Успешна', 'Неуспешна', 'Неприложима']);
    });
});
